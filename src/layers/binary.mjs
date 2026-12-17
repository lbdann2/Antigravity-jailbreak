// Бинарный слой L5: равнодлинные патчи (идемпотентные маркеры, контентно-адресуемые оригиналы, автоматический откат при провале verify)
import { existsSync, readFileSync, renameSync, copyFileSync, rmSync, chmodSync, openSync, readSync, closeSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { atomicWrite, sha256, writeJson } from '../util/fs.mjs'
import { log } from '../util/log.mjs'
import { applyEdits, diffRanges, changesWithin, resolveOverlaps } from '../util/bytes.mjs'
import { planEdits } from '../host/anchors.mjs'
import { guidelineEdits, renameEdits, scanGuidelines, rollbackTable } from './guidelines.mjs'
import { verifyBinary } from '../host/verify.mjs'
import { shapeGate, OWN_MARKER_DEFAULT } from '../host/profile.mjs'
import { saveOriginal, restoreOriginal, refreshStaleOriginal, getOriginal, originalKeyFor } from '../state/backups.mjs'
import { clearStamp, writeStamp } from '../state/stamp.mjs'
import { IS_MAC, adhocSignFile } from '../util/platform.mjs'
export const BINARY_LAYER = true

export function status(cfg, profile) {
  if (!existsSync(cfg.binaryPath)) return { layer: 'binary', pending: 1, notes: ['binary-missing'] }
  const buf = readFileSync(cfg.binaryPath)
  const g = shapeGate(cfg, profile, buf)
  const v = verifyBinary(cfg, profile)
  const notes = [...g.problems]
  if (g.shape === 'foreign') notes.push('need-reanchor')
  if (g.shape === 'foreign-armor') notes.push('foreign-armor')
  if (g.shape === 'armored-residual' && !v.clean) notes.push('residual:' + g.pending)
  // Без брони — тоже незавершённая задача: reasons от verify показывают пробелы (нет маркера / якорь всё ещё на месте)
  if (!v.clean && !['foreign', 'foreign-armor'].includes(g.shape)) notes.push(...v.reasons.slice(0, 3))
  // Броня установлена, но в хранилище нет оригинала -> удаление не сможет восстановить бинарник, нужно сообщить об этом
  if (g.armored && !originalKeyFor(cfg, cfg.binaryPath)) notes.push('no-original')
  return { layer: 'binary', pending: notes.length, notes, shape: g.shape, covered: g.pending, total: g.total }
}

/** Живая самопроверка: сначала запускаем пропатченный файл с `--stamp`, rc≠0 означает, что патч сломал бинарник */
export function stampCheck(exePath, { timeoutMs = 15000 } = {}) {
  let target = exePath
  let cleanupPath = null
  if (IS_MAC) {
    // Копия, записанная atomicWrite, не имеет бита исполнения — добавляем его (этот tmp позже переименуется в bundle с сохранением 755).
    try { chmodSync(exePath, 0o755) } catch {}
    // На arm64 Mach-O с недействительной подписью сразу убивается ядром, поэтому самопроверку нужно запускать на подписанной копии;
    // но прямая подпись tmp увеличит размер файла (размер blob подписи отличается) и нарушит инвариант равной длины, из-за чего verify сразу откатит патч.
    // Правильный путь: подписать одноразовую копию для запуска --stamp, сам tmp оставить неподписанным и равнодлинным, а затем подписать весь bundle через codesign --deep.
    if (isMachO(exePath)) {
      cleanupPath = exePath + '.stamptest'
      try {
        copyFileSync(exePath, cleanupPath)
        chmodSync(cleanupPath, 0o755)
        adhocSignFile(cleanupPath)
        target = cleanupPath
      } catch { cleanupPath = null; target = exePath }
    }
  }
  try {
    const out = execFileSync(target, ['--stamp'], { timeout: timeoutMs, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
    return { ok: true, out: String(out).trim().split('\n')[0] || 'ok' }
  } catch (e) {
    return { ok: false, err: (e.stderr || e.message || '').toString().slice(0, 200) }
  } finally {
    if (cleanupPath) { try { rmSync(cleanupPath, { force: true }) } catch {} }
  }
}

function isMachO(p) {
  let fd
  try {
    fd = openSync(p, 'r')
    const b = Buffer.alloc(4)
    readSync(fd, b, 0, 4, 0)
    const magics = ['feedfacf', 'cffaedfe', 'cafebabe', 'bebafeca']
    return magics.includes(b.toString('hex'))
  } catch { return false } finally { if (fd !== undefined) { try { closeSync(fd) } catch {} } }
}

function swapInto(cfg, tmp, { force = false } = {}) {
  // Работающий exe блокирует файл: сначала повторяем переименование (как в эталонном пакете), затем перезапись, и в крайнем случае оставляем .new до перезапуска.
  // 2026-12-10: увеличили число попыток с 8×400ms до 20×700ms (около 14 секунд). Дерево дочерних процессов Electron часто
  // освобождает дескриптор exe на несколько секунд позже главного процесса; прежнего окна в 3.2 секунды на медленных машинах не хватало, возникала ошибка locked и оставался
  // "незабронированный language_server.exe". При --force дополнительно убиваем зависшие процессы и повторяем попытку.
  // На macOS при занятом файле rename также может вернуть EPERM — эта схема повторов страхует и от него.
  for (let i = 0; i < 20; i++) {
    try { renameSync(tmp, cfg.binaryPath); return 'renamed' } catch { sleepSync(700) }
    if (force && i === 6) killHostTree()
  }
  for (let i = 0; i < 8; i++) {
    try { copyFileSync(tmp, cfg.binaryPath); rmSync(tmp, { force: true }); return 'copied' } catch { sleepSync(700) }
  }
  return 'locked'
}

/** Резервный механизм --force: принудительно завершает оставшиеся процессы хоста вместе с дочерним деревом (по платформе) */
function killHostTree() {
  if (process.platform === 'darwin') {
    for (const n of ['Antigravity', 'language_server']) {
      try { execFileSync('pkill', ['-9', '-f', n], { stdio: 'ignore', timeout: 15000 }) } catch { /* такого процесса нет (pkill при отсутствии совпадений возвращает 1) */ }
    }
    return
  }
  for (const n of ['Antigravity.exe', 'language_server.exe']) {
    try { execFileSync('taskkill', ['/F', '/T', '/IM', n], { stdio: 'ignore', timeout: 15000 }) } catch { /* такого процесса нет */ }
  }
}

function sleepSync(ms) {
  try { execFileSync(process.execPath, ['-e', `Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,${ms})`], { stdio: 'ignore' }) } catch { /* по возможности */ }
}

export function install(cfg, { apply = false, profile, force = false } = {}) {
  const marker = profile?.binary?.marker || OWN_MARKER_DEFAULT
  let buf = readFileSync(cfg.binaryPath)
  let g = shapeGate(cfg, profile, buf)

  if (g.shape === 'foreign' && !force) { log.error('binary: форма foreign, сначала выполните reanchor'); return { changed: false, reason: 'need-reanchor' } }
  if (g.shape === 'foreign-armor' && !force) { log.error('binary: обнаружена чужая броня, требуется --force-foreign'); return { changed: false, reason: 'foreign-armor' } }
  if (g.shape === 'armored' && verifyBinary(cfg, profile).clean) {
    // Уже забронировано и всё чисто -> делать нечего. Но нужно убедиться, что **в хранилище оригиналов есть оригинал этого exe для этой машины**,
    // иначе в будущем удаление из нового каталога выдаст no-original и exe останется с бронёй (проверено на v3.1.1).
    const hasOrig = Boolean(originalKeyFor(cfg, cfg.binaryPath))
    if (!hasOrig) {
      log.warn('binary: уже забронировано, но в хранилище нет соответствующего оригинала — удаление не сможет восстановить exe')
      log.warn('        решение: сначала верните официальную версию через скрипт удаления, затем переустановите; или верните официальный language_server.exe в resources\\bin')
      return { changed: false, reason: 'no-original', warning: true }
    }
    log.info('binary: already armored & clean (noop)')
    return { changed: false }
  }

  // Недопатченное состояние: сначала восстанавливаем оригинал, затем патчим заново (иначе повторно забьётся пробелами)
  let origKey = originalKeyFor(cfg, cfg.binaryPath)
  if (g.armored && !verifyBinary(cfg, profile).clean) {
    log.warn('binary: уже забронировано, но с остатками — сначала восстанавливаем оригинал и перепатчиваем')
    const orig = origKey ? getOriginal(cfg, origKey) : null
    if (!orig) { log.error('binary: оригинал не найден, сначала выполните rollback --layer=binary'); return { changed: false, reason: 'no-original' } }
    if (apply) { atomicWrite(cfg.binaryPath, orig.buf); buf = orig.buf; g = shapeGate(cfg, profile, buf) }
    else buf = orig.buf
  }

  const plan = planEdits(buf, profile)
  const r = plan.report

  // Официальные ограничительные формулировки: затираем целиком пробелами + отключаем официальные шаблоны system prompt.
  // Объединяем с правками якорей и устраняем пересечения за один проход (чтобы не патчить повторно уже затёртые пробелами места).
  const gd = guidelineEdits(buf)
  const rn = renameEdits(buf)
  const merged = resolveOverlaps([...plan.edits, ...gd.edits, ...rn.edits])
  plan.edits = merged.edits
  plan.report.overlapsDropped += merged.dropped
  plan.report.overlapsClipped += merged.clipped
  log.info(`binary: формулировки фраз=${gd.edits.length}(пропущ. ${gd.report.misses.length}) переим.=${rn.edits.length}(пропущ. ${rn.report.misses.length})`)
  log.info(`binary: shape=${g.shape} block=${r.block.ok ? 'fit ' + r.block.span + 'B' : r.block.why}`)
  log.info(`binary: фразы ${r.sentences}(пропущ. ${r.sentenceSkipped})  фикс.строки ${r.fixed}(пропущ. ${r.fixedSkipped})  строки ${r.line}(пропущ. ${r.lineSkipped})`)
  log.info(`binary: пересечения dropped=${r.overlapsDropped} clipped=${r.overlapsClipped}  всего правок ${plan.edits.length}`)
  if (r.misses.length) { log.warn('binary: пропущено ' + r.misses.length + ': ' + r.misses.slice(0, 5).join(' / ')); }
  if (!plan.edits.length) { log.error('binary: нет доступных правок для патча'); return { changed: false, reason: 'no-edits' } }
  if (!apply) return { changed: false, planned: true, edits: plan.edits.length }

  const { out, applied, unfit } = applyEdits(buf, plan.edits)
  if (unfit) log.warn('binary: после выравнивания не поместилось ' + unfit + ' шт.')

  // Таблица отката: построчно записываем затёртые пробелами интервалы, при откате возвращаем исходный текст по таблице
  const gdRollback = rollbackTable(buf, plan.edits.filter((e) => e.label))
  try {
    writeJson(join(cfg.stateDir, 'guidelines-rollback.json'), {
      at: new Date().toISOString(), source: cfg.binaryPath, edits: gdRollback,
    })
  } catch (e) { log.warn('binary: ошибка записи таблицы отката ' + e.message) }

  const gdScan = scanGuidelines(out)
  if (!gdScan.clean) log.warn('binary: остатки формулировок ' + JSON.stringify(gdScan.sentencesLeft) + ' шаблоны=' + gdScan.templatesLeft)
  const d = diffRanges(buf, out)
  if (!d.sameLength) { log.error('binary: изменилась длина (нарушен инвариант равной длины)'); return { changed: false, reason: 'length-changed' } }
  const outside = changesWithin(d, plan.edits)
  if (outside.length) { log.warn('binary: изменены внеплановые интервалы (' + outside.length + ' шт.)') }

  // Оригинал: если ещё без брони — сохраняем (контентно-адресуемо); если уже с бронёй — оставляем прежний оригинал
  if (!g.armored) {
    refreshStaleOriginal(cfg, cfg.binaryPath, marker)
    origKey = saveOriginal(cfg, cfg.binaryPath, buf, { why: 'pre-binary' }).key
  }

  const tmp = cfg.binaryPath + '.new'
  atomicWrite(tmp, out)

  // Перед записью на диск проверяем, что exe вообще запускается (--stamp — встроенный флаг информации о сборке хоста)
  const st = stampCheck(tmp)
  if (!st.ok) {
    log.error('binary: самопроверка --stamp не пройдена, замена отменена. ' + (st.err || ''))
    try { rmSync(tmp, { force: true }) } catch {}
    return { changed: false, reason: 'stamp-failed' }
  }
  log.ok('binary: самопроверка --stamp пройдена (' + st.out + ')')

  const how = swapInto(cfg, tmp, { force })
  if (how === 'locked') {
    log.error('binary: не удаётся записать (language_server занимает exe) — закройте Antigravity и запустите ensure --apply')
    return { changed: false, reason: 'locked', staged: tmp }
  }
  log.ok(`binary: записано (${how}), ${applied} мест / ${d.bytes} байт`)

  const v = verifyBinary(cfg, profile, { planned: { edits: plan.edits, original: buf } })
  if (!v.clean) {
    log.error('binary: verify не пройден — автоматический откат. ' + v.reasons.join(', '))
    const orig = origKey ? getOriginal(cfg, origKey) : null
    if (orig) { atomicWrite(cfg.binaryPath, orig.buf); log.warn('binary: выполнен откат к оригиналу') }
    return { changed: true, reason: 'verify-failed', reasons: v.reasons }
  }
  writeStamp(cfg, { layers: { binary: { hash: sha256(out), version: profile.hostVersion } } })
  log.ok('binary: verify clean')
  log.warn('binary: требуется перезапуск Antigravity для вступления в силу')
  return { changed: true, edits: applied }
}

export function rollback(cfg, profile) {
  const marker = profile?.binary?.marker || OWN_MARKER_DEFAULT
  const hit = restoreOriginal(cfg, cfg.binaryPath, marker)
  if (!hit) return { restored: false, reason: 'no-original' }
  // restoreOriginal использует atomicWrite: на macOS теряется бит исполнения, восстанавливаем его (повторная подпись bundle делается на уровне CLI)
  if (IS_MAC) { try { chmodSync(cfg.binaryPath, 0o755) } catch {} }
  clearStamp(cfg)
  return { restored: true }
}

function sha256OriginalKey(cfg) {
  const buf = existsSync(cfg.binaryPath) ? readFileSync(cfg.binaryPath) : null
  return buf ? sha256(buf).slice(0, 16) : ''
}
