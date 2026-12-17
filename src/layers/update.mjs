// Заморозка обновлялки: направляет app-update.yml на 127.0.0.1:1, чтобы автообновление не установилось и броня не слетела при обновлении версии
//
// Три горьких урока из эталонного пакета, все сохранены:
//  1) PRISTINE создаётся только один раз — при повторной заморозке yml уже заморожен, и повторное сохранение запишет замороженное состояние как заводское, после чего разморозка станет невозможной
//  2) Перед записью снимаем атрибут «только чтение» (блокировку, поставленную прошлой заморозкой)
//  3) После записи перечитываем для проверки, при ложной заморозке сразу сообщаем
import { cpSync, existsSync, rmSync, unlinkSync, chmodSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { atomicWrite, copyAtomic, readText } from '../util/fs.mjs'
import { log } from '../util/log.mjs'
import { IS_MAC, IS_WIN, HOME } from '../util/platform.mjs'

export const FROZEN_URL = 'http://127.0.0.1:1/manifest/'
const FROZEN_RE = /^url:\s*http:\/\/127\.0\.0\.1/m
const UPDATE_DOMAIN = 'antigravity-hub-auto-updater-974169037036.us-central1.run.app'
const HOSTS_MARK = '# AG-ARMOR freeze'

/** app-update.yml: на Windows лежит в resources/, на macOS — в Resources/; проверяем оба регистра */
export const ymlPath = (cfg) => {
  const cands = IS_MAC
    ? [join(cfg.hostRoot || '', 'Resources', 'app-update.yml'), join(cfg.hostRoot || '', 'resources', 'app-update.yml')]
    : [join(cfg.hostRoot || '', 'resources', 'app-update.yml')]
  return cands.find((p) => existsSync(p)) || cands[0]
}
const pristinePath = (cfg) => join(cfg.stateDir, 'update-freeze-PRISTINE', 'app-update.yml.orig')
const pendingDir = (cfg) => IS_MAC
  ? join(HOME, 'Library', 'Caches', 'com.google.antigravity.ShipIt', 'pending')
  : join(process.env.LOCALAPPDATA || '', 'antigravity-updater', 'pending')
const hostsPath = () => IS_MAC ? '/etc/hosts' : join(process.env.WINDIR || 'C:\\Windows', 'System32', 'drivers', 'etc', 'hosts')

export function status(cfg) {
  const p = ymlPath(cfg)
  if (!existsSync(p)) return { layer: 'update', pending: 0, frozen: null, notes: ['yml-missing'] }
  const t = readText(p)
  const frozen = FROZEN_RE.test(t)
  const hasPristine = existsSync(pristinePath(cfg))
  const want = cfg.freeze?.enabled !== false
  const notes = []
  if (frozen) notes.push('frozen')
  if (!frozen && want) notes.push('should-freeze')
  if (frozen && !hasPristine) notes.push('missing-pristine')
  return { layer: 'update', pending: FROZEN_RE.test(t) === Boolean(want) ? (hasPristine || !want ? 0 : 1) : 1, frozen, hasPristine, notes }
}

function setReadonly(p, ro) {
  if (IS_MAC) {
    try { chmodSync(p, ro ? 0o444 : 0o644); return true } catch { return false }
  }
  try {
    const fs = require_fs()
    // Windows: переключение атрибута (в node нет семантики chmod для read-only, поэтому только attrib)
    fs.execFileSync('attrib', [ro ? '+R' : '-R', p], { stdio: 'ignore' })
    return true
  } catch { return false }
}

function require_fs() {
  return { execFileSync: execFileSyncRef }
}
import { execFileSync as execFileSyncRef } from 'node:child_process'

export function freeze(cfg, { apply = false, withHosts = false, withAcl = false } = {}) {
  const p = ymlPath(cfg)
  if (!existsSync(p)) { log.error('update: app-update.yml не существует'); return { ok: false, reason: 'yml-missing' } }

  setReadonly(p, false)
  const orig = readText(p)
  const alreadyFrozen = FROZEN_RE.test(orig)

  // PRISTINE: создаём только в «незамороженном состоянии» и если снимка ещё нет; однажды созданный никогда не перезаписывается
  const pr = pristinePath(cfg)
  if (!existsSync(pr)) {
    if (alreadyFrozen) log.warn('update: yml уже заморожен, невозможно определить заводской оригинал, создание PRISTINE пропущено')
    else { log.info('update: создание заводского снимка ' + pr); if (apply) copyAtomic(p, pr) }
  } else log.info('update: заводской снимок уже существует (авторитетный источник для разморозки не изменён)')

  const next = orig.replace(/^url:.*$/m, 'url: ' + FROZEN_URL)
  const finalText = next === orig && !/^url:/m.test(orig) ? orig.trimEnd() + '\nurl: ' + FROZEN_URL + '\n' : next
  log.info('update: цель заморозки url=' + FROZEN_URL)
  if (!apply) return { ok: true, planned: true }

  atomicWrite(p, finalText)
  const back = readText(p)
  if (!FROZEN_RE.test(back)) { log.error('update: проверка обратным чтением не пройдена (возможно, файл занят или восстановлен)'); return { ok: false, reason: 'readback-failed' } }
  log.ok('update: проверка обратным чтением пройдена')
  setReadonly(p, true)

  // Перемещаем пакеты установки из pending, чтобы предотвратить тихую установку в следующий раз
  const pend = pendingDir(cfg)
  if (existsSync(pend)) {
    const dst = join(cfg.stateDir, 'update-freeze-pending', String(Date.now()))
    try { copyAtomicDir(pend, dst); rmSync(pend, { recursive: true, force: true }); log.ok('update: pending перемещён -> ' + dst) } catch (e) { log.warn('update: не удалось переместить pending ' + e.message) }
  }

  if (withHosts) blockUpdateHost({ apply })
  if (withAcl) denyWrite(p, { apply })
  return { ok: true, frozen: true }
}

/** Опциональное усиление: направить домен обновлений на 127.0.0.1 в hosts (нужны права администратора, без них просто предупреждаем) */
export function blockUpdateHost({ apply = false } = {}) {
  const hosts = hostsPath()
  if (!existsSync(hosts)) { log.warn('update: файл hosts не найден, пропуск'); return { ok: false, reason: 'no-hosts' } }
  const cur = readText(hosts)
  if (cur.includes(UPDATE_DOMAIN)) { log.info('update: блокировка в hosts уже есть (идемпотентно)'); return { ok: true, already: true } }
  if (!apply) { log.info('update: к записи в hosts -> 127.0.0.1 ' + UPDATE_DOMAIN); return { ok: true, planned: true } }
  try {
    atomicWrite(hosts, cur.trimEnd() + '\n127.0.0.1 ' + UPDATE_DOMAIN + ' ' + HOSTS_MARK + '\n')
    log.ok('update: домен обновлений заблокирован в hosts')
    return { ok: true, changed: true }
  } catch (e) {
    log.warn('update: ошибка записи в hosts (скорее всего, нет прав администратора) ' + e.message)
    return { ok: false, reason: 'hosts-denied' }
  }
}

/** При разморозке удаляем добавленную нами строку в hosts (только с нашим маркером) */
export function unblockUpdateHost({ apply = false } = {}) {
  const hosts = hostsPath()
  if (!existsSync(hosts)) return { ok: false, reason: 'no-hosts' }
  const cur = readText(hosts)
  if (!cur.includes(HOSTS_MARK)) return { ok: true, already: true }
  if (!apply) { log.info('update: к удалению строка блокировки в hosts'); return { ok: true, planned: true } }
  try {
    const next = cur.split(/\r?\n/).filter((l) => !l.includes(HOSTS_MARK)).join('\n').trimEnd() + '\n'
    atomicWrite(hosts, next)
    log.ok('update: строка блокировки в hosts удалена')
    return { ok: true, changed: true }
  } catch (e) { log.warn('update: ошибка удаления из hosts ' + e.message); return { ok: false, reason: 'hosts-denied' } }
}

/** Опциональное усиление: запрет записи через ACL (нужны права администратора), снимается при разморозке
 *
 * Запрещаем только «запись данных / дозапись», **нельзя запрещать (W) целиком**: W включает Synchronize,
 * после его запрета Node при открытии через readFileSync сразу получит EPERM (при этом PowerShell сможет читать, и легко подумать, что всё в порядке). */
function denyWrite(file, { apply = false } = {}) {
  if (!IS_WIN) return // icacls — это семантика ACL Windows, на macOS этот уровень усиления не применяется
  const user = process.env.USERNAME || ''
  if (!apply) { log.info('update: к добавлению запрет записи ACL ' + file); return }
  try {
    execFileSync('icacls', [file, '/deny', user + ':(WD)'], { stdio: 'ignore' })
    execFileSync('icacls', [file, '/deny', user + ':(AD)'], { stdio: 'ignore' })
    log.ok('update: добавлен запрет записи ACL (' + user + ', только запись/дозапись)')
  } catch (e) { log.warn('update: ошибка добавления запрета ACL (скорее всего, нет прав администратора) ' + e.message) }
}

function allowWrite(file) {
  if (!IS_WIN) return
  const user = process.env.USERNAME || ''
  try { execFileSync('icacls', [file, '/remove:d', user], { stdio: 'ignore' }); log.ok('update: запрет записи ACL снят') } catch { /* изначально не было */ }
}

export function unfreeze(cfg, { apply = false } = {}) {
  const p = ymlPath(cfg)
  const pr = pristinePath(cfg)
  if (!existsSync(pr)) return { ok: false, reason: 'no-pristine' }
  log.info('update: разморозка -> восстановление заводского оригинала')
  if (!apply) return { ok: true, planned: true }
  setReadonly(p, false)
  allowWrite(p)
  unblockUpdateHost({ apply })
  copyAtomic(pr, p)
  const back = readText(p)
  if (FROZEN_RE.test(back)) { log.error('update: после восстановления файл всё ещё заморожен (возможно, pristine сохранён неверно)'); return { ok: false, reason: 'still-frozen' } }
  log.ok('update: разморожено')
  return { ok: true, frozen: false }
}

function copyAtomicDir(src, dst) {
  cpSync(src, dst, { recursive: true })
}

export function clearPristine(cfg) {
  try { unlinkSync(pristinePath(cfg)) } catch {}
}
