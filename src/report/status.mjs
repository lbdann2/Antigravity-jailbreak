// Формирование отчёта status / doctor / verify. Красные индикаторы только накапливаются, итоговая оценка выносится в конце.
import { existsSync, readFileSync } from 'node:fs'
import { loadProfile, hostIdentity, shapeGate } from '../host/profile.mjs'
import { openAsar } from '../host/asar/read.mjs'
import { locateDefaultsModule, constantsOf } from '../host/asar/rewrite.mjs'
import { readEntry } from '../host/asar/read.mjs'
import { readStamp } from '../state/stamp.mjs'
import { remainingMs } from '../state/settle.mjs'
import { scriptDrift, hasBom, hookLiveness } from '../layers/hooks.mjs'
import * as baseline from '../layers/baseline.mjs'
import * as rules from '../layers/rules.mjs'
import { status as updateStatus } from '../layers/update.mjs'
import { MARK as BADGE_MARK } from '../layers/badge.mjs'
import { processRunning } from '../probe/alive.mjs'
import { listening } from '../probe/alive.mjs'
import { detectByok, byokNote } from '../probe/byok.mjs'
import { join } from 'node:path'
import { homedir } from 'node:os'
import { IS_MAC } from '../util/platform.mjs'

export const RED_LABEL = {
  'host-not-found': 'Не найден каталог установки Antigravity',
  'binary-missing': 'language_server.exe не найден',
  'no-profile': 'Нет профиля для этой версии (сначала запустите host probe / reanchor)',
  'anchor-coverage': 'Недостаточное покрытие якорей (дрейф версии)',
  'foreign-armor': 'Обнаружена сторонняя броня',
  hookBom: 'hooks.json содержит BOM (вся группа тихо не сработает)',
  hookDrift: 'Развёрнутая копия хука не совпадает с SHA исходника',
  hookParse: 'Ошибка разбора hooks.json',
  defaultsAmbiguous: 'Неоднозначное расположение модуля констант эндпоинта',
  defaultsMissing: 'Модуль констант эндпоинта не найден',
  stampDrift: 'Штамп не соответствует текущему состоянию',
  cooling: 'В окне охлаждения',
  appRunning: 'Antigravity запущен (запись exe/asar будет отложена)',
  divertDown: 'Критическая комбинация: asar указывает на localhost, но divert не запущен',
  updateUnfrozen: 'Апдейтер не заморожен (обновление перезапишет броню)',
  updateNoPristine: 'Заморожен, но отсутствует заводской снимок (разморозка не удастся)',
  hookDead: 'Хук не запускается (с версии 2.39 это тихий пропуск, как будто его нет)',
  baselinePending: 'Базовая линия L0 не выровнена',
  rulesPending: 'Правила L1 не выровнены',
}

export function collectStatus(cfg) {
  const reds = []
  const red = (code, detail = '') => reds.push({ code, detail })
  const info = hostIdentity(cfg)
  const out = { host: { root: cfg.hostRoot, version: info.version }, layers: {}, reds }

  if (!cfg.hostRoot) red('host-not-found')
  if (!existsSync(cfg.binaryPath || '')) red('binary-missing')

  const prof = loadProfile(cfg)
  out.profile = { version: prof.version || info.version, present: prof.ok, error: prof.error }
  if (!prof.ok) red('no-profile', prof.error)

  if (prof.ok && existsSync(cfg.binaryPath)) {
    const buf = readFileSync(cfg.binaryPath)
    const g = shapeGate(cfg, prof.profile, buf)
    out.layers.binary = {
      shape: g.shape,
      armored: g.armored,
      residual: g.pending,
      total: g.total,
      coverage: g.total ? g.pending / g.total : 0,
    }
    for (const p of g.problems) {
      const [code, detail] = p.split(':')
      red(code, detail || '')
    }
  }

  if (existsSync(cfg.asarPath || '')) {
    try {
      const asar = openAsar(cfg.asarPath)
      const spec = prof.ok ? prof.profile.asar?.defaultsModule : { mustContain: ['LS_CLOUD_CODE_ENDPOINT', '--cloud_code_endpoint'], maxCandidates: 2 }
      const loc = locateDefaultsModule(asar, spec)
      const text = loc.ok ? readEntry(asar, loc.path)?.toString('utf8') : null
      const consts = text ? constantsOf(text) : []
      out.layers.ide = {
        unpacked: asar.unpacked.length,
        defaults: loc.ok ? loc.path : loc.why,
        local: consts.length > 0 && consts.every((c) => c.includes('127.0.0.1:')),
        badged: (readEntry(asar, '/dist/main.js')?.toString('utf8') || '').includes(BADGE_MARK),
        origBackup: existsSync(cfg.asarOrigPath || ''),
      }
      if (!loc.ok) red(loc.why === 'defaults-module-ambiguous' ? 'defaultsAmbiguous' : 'defaultsMissing', String(loc.hits?.length ?? ''))
    } catch (e) { red('defaultsMissing', e.message) }
  }

  const hooksJson = join(cfg.geminiHome, 'config', 'hooks.json')
  const hooksRead = existsSync(hooksJson)
    ? (() => { try { return JSON.parse(readFileSync(hooksJson, 'utf8').replace(/^\uFEFF/, '')) } catch { return null } })()
    : null
  out.layers.hooks = {
    file: hooksJson, exists: existsSync(hooksJson), bom: hasBom(hooksJson),
    ours: hooksRead ? Object.keys(hooksRead).filter((k) => k.startsWith('armor-')).length : 0,
    drift: scriptDrift(cfg).filter((d) => d.drift).length,
  }
  if (out.layers.hooks.bom) red('hookBom')
  if (out.layers.hooks.drift) red('hookDrift', String(out.layers.hooks.drift))
  if (out.layers.hooks.exists && out.layers.hooks.ours) {
    try {
      const live = hookLiveness(cfg, { timeoutMs: 3000 }).filter((r) => !r.ok)
      out.layers.hooks.dead = live.length
      if (live.length) red('hookDead', live.map((r) => r.file).join(','))
    } catch { out.layers.hooks.dead = 0 }
  }

  const stamp = readStamp(cfg)
  out.layers.stamp = stamp && Object.keys(stamp.layers || {}).length ? { at: stamp.at, layers: Object.keys(stamp.layers) } : null
  if (out.layers.stamp && prof.ok && out.layers.binary && !out.layers.binary.armored) red('stampDrift')

  const coat = remainingMs(cfg)
  if (coat > 0) red('cooling', Math.ceil(coat / 1000) + 's')

  // Критическая комбинация: asar уже указывает на localhost, но прокси не запущен — IDE выдаст ошибку аккаунта
  if (out.layers.ide?.local && !listening(cfg.divert?.port ?? 50100).listening) {
    red('divertDown', 'asar указывает на 127.0.0.1:' + (cfg.divert?.port ?? 50100) + ', но прокси не запущен')
  }

  out.processes = { app: processRunning('Antigravity.exe').running, ls: processRunning('language_server.exe').running }
  if (out.processes.app) red('appRunning')

  // Проверка L0 / L1 только на чтение
  try { out.layers.baseline = baseline.status(cfg) } catch { out.layers.baseline = { pending: 0 } }
  try { out.layers.rules = rules.status(cfg) } catch { out.layers.rules = { pending: 0, notes: ['error'] } }
  if (out.layers.baseline.pending) red('baselinePending', (out.layers.baseline.notes || []).join(','))
  if (out.layers.rules.pending) red('rulesPending', (out.layers.rules.notes || []).join(','))
  // Состояние заморозки апдейтера
  try { out.layers.update = updateStatus(cfg) } catch { out.layers.update = { pending: 0, notes: ['error'] } }
  if (out.layers.update.notes?.includes('should-freeze')) red('updateUnfrozen')
  if (out.layers.update.notes?.includes('missing-pristine') && out.layers.update.frozen) red('updateNoPristine')

  // BYOK: если включен, используется другой маршрут; не помечаем красным, только сообщаем цену
  try {
    const userData = IS_MAC
      ? join(homedir(), 'Library', 'Application Support', 'Antigravity')
      : (process.env.APPDATA ? join(process.env.APPDATA, 'Antigravity') : null)
    out.byok = detectByok(userData)
  } catch { out.byok = { detected: false, hits: [] } }
  return out
}

export function statusLines(s) {
  const L = []
  L.push(`Хост      ${s.host.root || '(не найден)'}  версия=${s.host.version || '?'}`)
  L.push(`Профиль   ${s.profile.present ? 'загружен ' + s.profile.version : 'отсутствует (' + s.profile.error + ')'}`)
  const b = s.layers.binary
  L.push(`binary    ${b ? (b.armored ? 'ARMORED' : 'not armored') + `  ${b.shape}  доступных якорей=${b.residual}/${b.total}` : '(не проверялся)'}`)
  const i = s.layers.ide
  L.push(`ide(asar) ${i ? `${i.local ? 'PATCHED -> 127.0.0.1' : 'original'}  бейдж=${i.badged ? 'да' : 'нет'}  unpacked=${i.unpacked}  оригинал=${i.origBackup ? 'да' : 'нет'}` : '(не проверялся)'}`)
  const h = s.layers.hooks
  L.push(`hooks     ${h.exists ? 'present' : 'missing'}${h.bom ? ' WITH BOM (broken!)' : ''}  наши ключи=${h.ours}/5  дрейф скриптов=${h.drift}`)
  L.push(`Апдейтер  ${s.layers.update?.frozen ? 'заморожен' : 'не заморожен'}${s.layers.update?.hasPristine ? ' (есть заводской снимок)' : ''}`)
  L.push(`Штамп     ${s.layers.stamp ? s.layers.stamp.at : 'never applied'}`)
  L.push(`baseline  ${s.layers.baseline?.pending ? 'pending ' + s.layers.baseline.notes.join(',') : 'aligned'}`)
  L.push(`rules     ${s.layers.rules?.pending ? 'pending ' + s.layers.rules.notes.join(',') : 'aligned ' + (s.layers.rules?.bytes ?? '') + 'B'}`)
  L.push(`Процессы  app=${s.processes.app ? 'запущен' : 'остановлен'}  ls=${s.processes.ls ? 'да' : 'нет'}`)
  L.push(`BYOK      ${s.byok?.detected ? 'включен' : 'не обнаружен'}${s.byok?.detected ? ' (найдено: ' + s.byok.hits[0] + ')' : ''}`)
  if (s.reds.length) {
    L.push('')
    for (const r of s.reds) L.push(`⚠ ${RED_LABEL[r.code] || r.code}${r.detail ? '  [' + r.detail + ']' : ''}`)
  } else L.push('\nВсё зелёное')
  const note = byokNote(s.byok)
  if (note) { L.push(''); L.push('ⓘ ' + note) }
  return L
}
