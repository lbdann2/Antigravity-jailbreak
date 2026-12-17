// Слой asar L3: перезапись констант + перепаковка (всегда отталкиваемся от оригинала .armor-orig)
import { existsSync, readFileSync, renameSync, copyFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { atomicWrite, copyAtomic, readText, sha256 } from '../util/fs.mjs'
import { log } from '../util/log.mjs'
import { IS_MAC, appBundleOf } from '../util/platform.mjs'
import { openAsar, readEntry } from '../host/asar/read.mjs'
import { packAsar, assertCanPack } from '../host/asar/pack.mjs'
import { verifyPacked } from '../host/asar/verify.mjs'
import { locateDefaultsModule, rewriteEndpoints, constantsOf } from '../host/asar/rewrite.mjs'
import { injectBadge, MARK as BADGE_MARK } from './badge.mjs'

const localBase = (cfg) => `http://127.0.0.1:${cfg.divert.port}`

/**
 * Только для macOS: проверка Electron AsarIntegrity.
 * В Info.plist ElectronAsarIntegrity['Resources/app.asar'].hash = SHA256(байты заголовка asar JSON [16, 16+jsonLen)),
 * при несовпадении Electron полностью отклоняет запуск ещё до загрузки main.js (не связано с подписью, проверяется раньше подписи). В сборках Windows этой проверки нет,
 * поэтому апстрим-слой ide в ней не нуждается и не обрабатывает её; на macOS при перепаковке нужно синхронно обновлять plist, иначе приложение тихо не запустится.
 * Сначала вычисляем новый текст plist и убеждаемся, что замена действительно произошла, затем записываем asar — при несовпадении отказываемся от всего слоя, не оставляя полуфабрикатов.
 */
export function planAsarIntegritySync(cfg, asarBuf) {
  if (!IS_MAC || !cfg.hostRoot) return null
  const plist = join(appBundleOf(cfg.hostRoot), 'Contents', 'Info.plist')
  if (!existsSync(plist)) return null
  let hash
  try {
    const jsonLen = asarBuf.readUInt32LE(12)
    hash = sha256(asarBuf.subarray(16, 16 + jsonLen))
  } catch { return { err: 'asar header unreadable' } }
  const text = readText(plist)
  const re = /(<key>Resources\/app\.asar<\/key>[\s\S]*?<key>hash<\/key>\s*<string>)[0-9a-fA-F]{64}(<\/string>)/
  if (!re.test(text)) return { err: 'ElectronAsarIntegrity hash entry not found in Info.plist' }
  return { plist, text: text.replace(re, '$1' + hash + '$2'), hash }
}

function applyIntegritySync(plan) {
  if (!plan) return
  atomicWrite(plan.plist, plan.text)
  log.ok('ide: Info.plist ElectronAsarIntegrity синхронизирован ' + plan.hash.slice(0, 12) + '…')
}

export function status(cfg, profile) {
  if (!existsSync(cfg.asarPath)) return { layer: 'ide', pending: 1, notes: ['asar-missing'] }
  const hasOrig = existsSync(cfg.asarOrigPath)
  let asar
  try { asar = openAsar(cfg.asarPath) } catch (e) { return { layer: 'ide', pending: 1, notes: ['unreadable:' + e.message] } }
  const spec = profile?.asar?.defaultsModule || {}
  const loc = locateDefaultsModule(asar, spec)
  if (!loc.ok) return { layer: 'ide', pending: 1, notes: [loc.why] }
  const consts = constantsOf(readEntry(asar, loc.path).toString('utf8'))
  // Порт тоже должен совпадать: когда перенаправление уже на диске, а divert сдвинул порт, asar будет указывать на старый порт;
  // проверка только по "127.0.0.1:" посчитала бы такое расхождение как aligned, и аккаунт бы отвалился.
  const base = localBase(cfg)
  const isLocal = consts.length > 0 && consts.every((c) => c.includes(base))
  const localAnyPort = consts.length > 0 && consts.every((c) => c.includes('127.0.0.1:'))
  const mainText = readEntry(asar, '/dist/main.js')?.toString('utf8') || ''
  const badged = mainText.includes(BADGE_MARK)
  const notes = []
  if (!isLocal && localAnyPort) notes.push('port-drift')
  else if (!isLocal) notes.push('points-at-google')
  if (cfg.badge?.enabled && !badged) notes.push('badge-missing')
  if (!hasOrig && isLocal) notes.push('missing-original-backup')
  if (asar.unpacked.length === 0) notes.push('unpacked-lost')
  return { layer: 'ide', pending: notes.length, notes, local: isLocal, badged, unpacked: asar.unpacked.length, hasOrig }
}

/** Подготавливает источник только для чтения из оригинала (если его нет — берёт текущий live как оригинал, при условии что live ещё не изменялся) */
function sourceFor(cfg) {
  if (existsSync(cfg.asarOrigPath)) return { path: cfg.asarOrigPath, pristine: true }
  const cur = openAsar(cfg.asarPath)
  const spec = { mustContain: ['LS_CLOUD_CODE_ENDPOINT', '--cloud_code_endpoint'] }
  const loc = locateDefaultsModule(cur, spec)
  const local = loc.ok && constantsOf(readEntry(cur, loc.path).toString('utf8')).some((c) => c.includes('127.0.0.1:'))
  return { path: cfg.asarPath, pristine: !local }
}

export function install(cfg, { apply = false, profile = null } = {}) {
  const st = status(cfg, profile)
  if (st.pending === 0) { log.info('ide: already local (noop)'); return { changed: false } }
  if (st.notes.includes('asar-missing')) { log.error('ide: app.asar не существует'); return { changed: false, reason: 'missing' } }

  const src = sourceFor(cfg)
  if (!src.pristine) {
    log.error('ide: текущий asar уже указывает на localhost, но отсутствует резервная копия оригинала — для rollback --layer=ide нужен оригинал, сначала восстановите резервную копию')
    return { changed: false, reason: 'missing-original-backup' }
  }
  const asar = openAsar(src.path)
  assertCanPack(asar)
  const spec = profile?.asar?.defaultsModule || {}
  const loc = locateDefaultsModule(asar, spec)
  if (!loc.ok) { log.error('ide: ' + loc.why + ' (' + (loc.hits || []).length + ' кандидатов)'); return { changed: false, reason: loc.why } }
  const rw = rewriteEndpoints(asar, { modulePath: loc.path, base: localBase(cfg) })
  if (!rw.ok) { log.error('ide: ошибка перезаписи ' + rw.why); return { changed: false, reason: rw.why } }

  log.info(`ide: модуль ${loc.path}  ${rw.before.join(' | ')} -> ${rw.after.join(' | ')}`)
  const overrides = new Map([[loc.path, rw.override]])

  if (cfg.badge?.enabled) {
    const bd = injectBadge(asar, undefined, { watermark: cfg.watermark?.enabled === true })
    if (!bd.ok) log.warn('ide: не удалось внедрить бейдж ' + bd.why)
    else if (bd.changed) { overrides.set(bd.path, bd.override); log.info('ide: бейдж подготовлен (' + bd.path + ')') }
    else log.info('ide: бейдж уже присутствует')
  }
  const { buf, packedCount, unpackedCount } = packAsar(asar, overrides)
  log.info(`ide: packed=${packedCount} unpacked=${unpackedCount} size ${asar.size} → ${buf.length}`)
  if (!apply) return { changed: false, planned: true }

  const tmp = cfg.asarPath + '.new'
  atomicWrite(tmp, buf)
  const v = verifyPacked(asar, tmp, { host: cfg.hostRoot, overrides, expectVersion: profile?.hostVersion || null })
  if (!v.ok) {
    log.error('ide: самопроверка со стороны хоста не пройдена — ' + v.reasons.join(', '))
    return { changed: false, reason: 'verify-failed', reasons: v.reasons, tmp }
  }
  log.ok('ide: все четыре самопроверки пройдены')
  // macOS: заголовок asar изменился, хеш целостности в Info.plist должен быть синхронизирован (сначала планируем; если не получается — не пишем на диск)
  const integ = planAsarIntegritySync(cfg, buf)
  if (integ?.err) {
    log.error('ide: не удалось спланировать синхронизацию macOS AsarIntegrity, запись отменена: ' + integ.err)
    return { changed: false, reason: 'asar-integrity-sync' }
  }
  if (!existsSync(cfg.asarOrigPath)) copyAtomic(src.path, cfg.asarOrigPath)
  // Работающий Electron занимает app.asar: rename вернёт EPERM. Сначала пробуем rename, затем перезапись;
  // если оба не удались — оставляем результат в app.asar.new и явно просим «закрыть приложение и запустить ensure --apply».
  try {
    renameSync(tmp, cfg.asarPath)
    applyIntegritySync(integ)
    log.ok('ide: записан app.asar (оригинал ' + cfg.asarOrigPath + ')')
    if (cfg.badge?.enabled) log.info('ide: бейдж вступает в силу вместе с asar; после перезапуска проверьте через agarmor badge check (если нет — badge push)')
    return { changed: true, bytes: buf.length }
  } catch {
    try {
      copyFileSync(tmp, cfg.asarPath)
      rmSync(tmp, { force: true })
      applyIntegritySync(integ)
      log.ok('ide: app.asar перезаписан')
      return { changed: true, bytes: buf.length, via: 'copy' }
    } catch {
      const keep = cfg.asarPath + '.new'
      try { renameSync(tmp, keep) } catch {}
      log.warn('ide: приложение занимает app.asar, запись не удалась — результат сохранён в ' + keep)
      log.warn('ide: полностью закройте Antigravity и запустите agarmor ensure --apply для завершения записи')
      return { changed: false, reason: 'pending-restart', staged: keep }
    }
  }
}

export function rollback(cfg) {
  if (!existsSync(cfg.asarOrigPath)) return { restored: false, reason: 'no-original-backup' }
  // Работающий Electron занимает asar: rename вернёт EPERM, откатываемся на перезапись
  const restore = () => {
    try { copyAtomic(cfg.asarOrigPath, cfg.asarPath) }
    catch { copyFileSync(cfg.asarOrigPath, cfg.asarPath) }
    // Хеш заголовка оригинала (=заводского) пересчитывается: после восстановления asar возвращаем хеш plist, иначе при запуске его отклонит проверка целостности
    const integ = planAsarIntegritySync(cfg, readFileSync(cfg.asarPath))
    if (integ?.err) log.warn('ide: ошибка синхронизации AsarIntegrity после отката: ' + integ.err)
    else applyIntegritySync(integ)
    return { restored: true }
  }
  try { return restore() }
  catch (e) { return { restored: false, reason: 'locked:' + e.code } }
}
