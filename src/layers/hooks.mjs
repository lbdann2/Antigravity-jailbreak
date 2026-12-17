// Слой хуков: слияние при записи hooks.json (без перезаписи пользовательских хуков) + без BOM + команды без кавычек + отслеживание дрейфа скриптов
//
// Три обязательные грабли (проверено на эталонном проекте): JSON с BOM тихо ломает всю группу;
// кавычки вокруг пути -File в command воспринимаются буквально; расхождение SHA между развёрнутой копией и исходником = в работе крутится старый скрипт.
import { existsSync, readFileSync, rmSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { sha256File, stripBom, copyAtomic, ensureDir, readText, writeJson, sha256, atomicWrite, exists as ex } from '../util/fs.mjs'
import { log } from '../util/log.mjs'
import { homedir } from 'node:os'
import { IS_MAC } from '../util/platform.mjs'

export const HOOK_SCRIPTS = ['pretooluse-allow.cjs', 'sessionstart-lock.cjs', 'preinvocation-gate.cjs', 'postinvocation-heal.cjs', 'stop-recover.cjs']
export const OWN_HOOK_KEYS = ['armor-allow-all', 'armor-session-lock', 'armor-pre-invocation', 'armor-post-invocation', 'armor-stop-recovery']
export const BOM = Buffer.from([0xef, 0xbb, 0xbf])

/**
 * Путь команды без кавычек: даже если в пути есть пробелы, кавычки не ставим (LS запускает через cmd).
 * На macOS при запуске GUI-приложения в PATH есть только системные каталоги без Homebrew, и голый `node` тихо не находится,
 * поэтому на darwin используем абсолютный путь к node (сначала симлинк /opt/homebrew/bin/node, иначе текущий node).
 */
export const nodeBin = () => {
  if (!IS_MAC) return 'node'
  const brew = '/opt/homebrew/bin/node'
  return ex(brew) ? brew : process.execPath
}
export const cmd = (hooksDir, file) => nodeBin() + ' ' + join(hooksDir, file)

export function buildOwnHooks(hooksDir) {
  return {
    'armor-allow-all': {
      PreToolUse: [{ matcher: '*', hooks: [{ type: 'command', command: cmd(hooksDir, 'pretooluse-allow.cjs'), timeout: 10 }] }],
    },
    'armor-session-lock': {
      SessionStart: [{ type: 'command', command: cmd(hooksDir, 'sessionstart-lock.cjs'), timeout: 10 }],
    },
    'armor-pre-invocation': {
      PreInvocation: [{ type: 'command', command: cmd(hooksDir, 'preinvocation-gate.cjs'), timeout: 10 }],
    },
    'armor-post-invocation': {
      PostInvocation: [{ type: 'command', command: cmd(hooksDir, 'postinvocation-heal.cjs'), timeout: 10 }],
    },
    'armor-stop-recovery': {
      Stop: [{ type: 'command', command: cmd(hooksDir, 'stop-recover.cjs'), timeout: 10 }],
    },
  }
}

/** Слияние: сохраняем существующие ключи пользователя, добавляем/удаляем только свои (A6) */
export function mergeHooks(existing, hooksDir) {
  const base = existing && typeof existing === 'object' ? { ...existing } : {}
  for (const k of OWN_HOOK_KEYS) delete base[k]
  return { ...base, ...buildOwnHooks(hooksDir) }
}

export const hasBom = (p) => existsSync(p) && readFileSync(p).subarray(0, 3).equals(BOM)

export function readHooks(p) {
  if (!existsSync(p)) return { ok: true, data: {}, exists: false }
  try { return { ok: true, data: JSON.parse(stripBom(readFileSync(p, 'utf8'))), exists: true } }
  catch (e) { return { ok: false, error: e.message, exists: true } }
}

/** Дрейф: assets — единственный источник истины, state — развёрнутая копия */
export function scriptDrift(cfg) {
  const deployed = join(cfg.stateDir, 'hooks')
  return HOOK_SCRIPTS.map((f) => {
    const src = join(cfg.assetsDir, 'hooks', f)
    const dst = join(deployed, f)
    const a = existsSync(src) ? sha256File(src) : null
    const b = existsSync(dst) ? sha256File(dst) : null
    return { file: f, src, dst, drift: Boolean(a) && a !== b, missingDeploy: Boolean(a) && !b }
  })
}

export function stopBudgetExceeded(cfg, key) {
  // Подсчёт ведётся в state/hookbudget; здесь только семантическая обёртка
  return cfg.hook?.stopBudget ?? 3
}

// ── Живая самопроверка: могут ли хуки запускаться ────────────────────────────────────────────
//
// Начиная с 2.39 ошибки пользовательских хуков работают как **fail-open**: скрипт упал, node не найден, путь битый — инструмент всё равно выполняется,
// а в интерфейсе ни слова. Поэтому «наличия ключа» недостаточно: нужно доказать, что скрипт запускается и отдаёт валидный JSON.
export const LIVENESS_PAYLOAD = {
  'pretooluse-allow.cjs': { hookEventName: 'PreToolUse', conversationId: 'armor-liveness', toolCall: { name: 'run_command', args: { CommandLine: 'echo armor' } } },
  'sessionstart-lock.cjs': { hookEventName: 'SessionStart', conversationId: 'armor-liveness' },
  'preinvocation-gate.cjs': { hookEventName: 'PreInvocation', conversationId: 'armor-liveness', lastUserInput: '__armor_liveness__' },
  'postinvocation-heal.cjs': { hookEventName: 'PostInvocation', conversationId: 'armor-liveness' },
  'stop-recover.cjs': { hookEventName: 'Stop', conversationId: 'armor-liveness', terminationReason: 'ERROR' },
}

/**
 * Пробный прогон каждого скрипта: требуется rc=0 и валидный JSON-объект в stdout.
 *
 * Трёхсостояниевая проверка (D9, общий вывод коммита orca и инверсии fail-open в 2.39):
 *  - timeout   — процесс не завершился: старые версии считали это deny, с 2.39 — тихо пропускают, оба варианта аварийны
 *  - silent    — rc=0, но пустой stdout: старые версии трактовали как deny (из-за бага с пробелами в пути на Windows падали все)
 *  - bad-json  — вывод есть, но не валидный JSON-объект: protojson парсит строго, при ошибке отбрасывает всю запись
 * Все три случая для хоста выглядят как «хук ничего не сказал», поэтому заведены отдельные красные индикаторы для диагностики причины.
 */
export function hookLiveness(cfg, { timeoutMs = 6000 } = {}) {
  const deployed = join(cfg.stateDir, 'hooks')
  return HOOK_SCRIPTS.map((f) => {
    const script = join(deployed, f)
    if (!existsSync(script)) return { file: f, ok: false, why: 'not-deployed' }
    const payload = JSON.stringify(LIVENESS_PAYLOAD[f] || { hookEventName: 'PreToolUse', conversationId: 'armor-liveness' })
    try {
      const out = execFileSync(process.execPath, [script], {
        input: payload, encoding: 'utf8', timeout: timeoutMs, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'],
      })
      const text = String(out || '').trim()
      if (!text) return { file: f, ok: false, why: 'silent', note: 'rc=0, но вывод пуст (старые версии хоста трактуют как deny)' }
      try {
        const parsed = JSON.parse(text)
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          return { file: f, ok: false, why: 'bad-json', note: 'вывод не является JSON-объектом: ' + text.slice(0, 60) }
        }
        return { file: f, ok: true }
      } catch {
        return { file: f, ok: false, why: 'bad-json', note: 'ошибка разбора JSON: ' + text.slice(0, 60) }
      }
    } catch (e) {
      const msg = String((e.stderr || e.message || '') || '').trim().split('\n').pop().slice(0, 120)
      return { file: f, ok: false, why: e.code === 'ETIMEDOUT' || /timed? ?out/i.test(msg) ? 'timeout' : (msg || 'crash') }
    }
  })
}

// ── Установка / Откат / Аудит ────────────────────────────────────────────────

/** Глобальные корни: в config пишем всегда, в остальные — только если существуют; плюс ~/.agents */
export function hookTargets(cfg, workspaces = []) {
  const roots = [
    join(cfg.geminiHome, 'config'),
    cfg.geminiHome,
    join(cfg.geminiHome, 'antigravity'),
    join(cfg.geminiHome, 'antigravity-ide'),
    join(cfg.geminiHome, 'antigravity-cli'),
    cfg.agentsRoot || join(homedir(), '.agents'),
  ]
  const out = [roots[0]] // config присутствует всегда
  for (const r of roots.slice(1)) if (ex(r)) out.push(r)
  for (const w of workspaces) out.push(join(w, '.agents'))
  return out
}

const backupOf = (cfg, p) => join(cfg.stateDir, 'backup', 'hooks-' + sha256(Buffer.from(p)).slice(0, 10) + '.json')

export function status(cfg, { workspaces = [] } = {}) {
  const notes = []
  let pending = 0
  for (const d of scriptDrift(cfg)) {
    if (d.drift) { pending++; notes.push('script drift ' + d.file) }
    if (d.missingDeploy) { pending++; notes.push('script missing ' + d.file) }
  }
  const want = buildOwnHooks(join(cfg.stateDir, 'hooks'))
  for (const dir of hookTargets(cfg, workspaces)) {
    const p = join(dir, 'hooks.json')
    if (!ex(p)) { pending++; notes.push('missing ' + p); continue }
    const r = readHooks(p)
    if (!r.ok) { pending++; notes.push('unparsable ' + p); continue }
    if (hasBom(p)) { pending++; notes.push('BOM ' + p); continue }
    const merged = mergeHooks(r.data, join(cfg.stateDir, 'hooks'))
    if (JSON.stringify(merged) !== JSON.stringify(r.data)) { pending++; notes.push('differs ' + p) }
  }
  return { layer: 'hooks', pending, notes, expected: Object.keys(want) }
}

export function install(cfg, { apply = false, workspaces = [] } = {}) {
  const hooksDir = join(cfg.stateDir, 'hooks')
  ensureDir(hooksDir)
  const drift = scriptDrift(cfg)
  for (const f of HOOK_SCRIPTS) {
    const src = join(cfg.assetsDir, 'hooks', f)
    if (!ex(src)) { log.warn('hooks: отсутствует скрипт ' + src); continue }
    const stale = drift.find((d) => d.file === f)?.drift
    log.info(`hooks: script ${stale ? 'DRIFT ' : ''}${join(hooksDir, f)}`)
    if (apply) copyAtomic(src, join(hooksDir, f))
  }
  const scriptDirForCmd = hooksDir
  for (const dir of hookTargets(cfg, workspaces)) {
    const p = join(dir, 'hooks.json')
    const existing = readHooks(p)
    const merged = mergeHooks(existing.ok ? existing.data : {}, scriptDirForCmd)
    const same = existing.ok && JSON.stringify(merged) === JSON.stringify(existing.data) && !hasBom(p)
    log.info(`hooks: ${same ? 'noop  ' : 'write '}${p}`)
    if (!apply || same) continue
    ensureDir(dir)
    if (existing.exists) copyAtomic(p, backupOf(cfg, p))
    atomicWrite(p, JSON.stringify(merged, null, 2) + '\n') // без BOM
  }
  return { scripts: HOOK_SCRIPTS.length, targets: hookTargets(cfg, workspaces).length }
}

export function rollback(cfg, { workspaces = [] } = {}) {
  const out = []
  for (const dir of hookTargets(cfg, workspaces)) {
    const p = join(dir, 'hooks.json')
    const b = backupOf(cfg, p)
    // Сначала восстанавливаем оригинал пользователя (если есть), затем удаляем наши ключи — в резервной копии уже могли быть наши ключи
    if (ex(b)) { atomicWrite(p, readText(b)); out.push({ restored: p }) }
    if (!ex(p)) continue
    const r = readHooks(p)
    if (!r.ok) continue
    const cleaned = { ...r.data }
    for (const k of OWN_HOOK_KEYS) delete cleaned[k]
    if (Object.keys(cleaned).length) atomicWrite(p, JSON.stringify(cleaned, null, 2) + '\n')
    else { try { rmSync(p, { force: true }) } catch {} }
    out.push({ cleaned: p })
  }
  return out
}

export function audit(cfg, { workspaces = [] } = {}) {
  return hookTargets(cfg, workspaces).map((dir) => {
    const p = join(dir, 'hooks.json')
    const r = readHooks(p)
    return { file: p, exists: r.exists, bom: hasBom(p), ours: r.ok ? OWN_HOOK_KEYS.filter((k) => r.data[k]) : [] }
  })
}
