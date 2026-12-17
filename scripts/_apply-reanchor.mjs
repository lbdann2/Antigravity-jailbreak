// Применяет таблицу перепривязки якорей к профилю текущей версии и заранее строго проверяет каждую запись (только чтение хоста)
//
// Использование: node scripts/_apply-reanchor.mjs [--rebuild] [--apply]
// Таблица находится в profiles/_tables/<версия_хоста>.reanchor.mjs; если таблицы нет — делать нечего
// Без --apply выполняется только проверка и предварительный отчёт без записи профиля.
import { readFileSync, rmSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { loadConfig, profilePath } from '../src/util/paths.mjs'
import { readJson, writeJson } from '../src/util/fs.mjs'
import { lineBounds } from '../src/util/bytes.mjs'
import { hostVersion } from '../src/util/paths.mjs'
import { applyAccepted, saveProfile } from '../src/host/reanchor/accept.mjs'
import { getOriginal, originalKeyFor } from '../src/state/backups.mjs'


const cfg = loadConfig()
const apply = process.argv.includes('--apply')
const version = hostVersion(cfg.hostRoot)
const tableUrl = new URL('../profiles/_tables/' + version + '.reanchor.mjs', import.meta.url)
const { ENTRIES } = await import(tableUrl).catch(() => ({ ENTRIES: [] }))
if (!ENTRIES.length) { console.error('Нет таблицы перепривязки: profiles/_tables/' + version + '.reanchor.mjs'); process.exit(2) }
const path = profilePath(cfg, version)
// --rebuild: пересобрать профиль из таблицы carried и снова применить патчи (идемпотентно, можно повторять итерации)
if (process.argv.includes('--rebuild')) {
  rmSync(path, { force: true })
  execFileSync(process.execPath, ['scripts/build-profile.mjs'], { stdio: 'inherit' })
}
const profile = readJson(path, null)
if (!profile) { console.error('no profile: ' + path); process.exit(2) }

// Проверка всегда выполняется по оригиналу (в пропатченном live-файле зондов уже нет)
const marker = profile?.binary?.marker || '**[ARMOR v3]'
const live = readFileSync(cfg.binaryPath)
const origKey = originalKeyFor(cfg, cfg.binaryPath)
const orig = origKey ? getOriginal(cfg, origKey) : null
const buf = live.includes(Buffer.from(marker, 'utf8')) && orig ? orig.buf : live
console.log(buf === live ? 'База проверки: live (без патча)' : 'База проверки: оригинал по контент-адресации (уже пропатчен, сверка с оригиналом)')

const count = (s) => {
  const b = Buffer.from(s, 'utf8')
  let i = 0, n = 0
  for (;;) { const k = buf.indexOf(b, i); if (k < 0) break; n++; i = k + 1 }
  return n
}

const bad = []
const ok = []
const lineSeen = new Map()
let skippedDup = 0
for (const e of ENTRIES) {
  const n = count(e.probe)
  const pb = Buffer.byteLength(e.probe, 'utf8')
  const rb = Buffer.byteLength(e.repl, 'utf8')
  if (!n) { bad.push(`${e.id} зонд не найден: ${JSON.stringify(e.probe)}`); continue }
  if (e.kind === 'line') {
    if (e.probe.includes('\n')) { bad.push(`${e.id} строковый зонд содержит перевод строки`); continue }
    // Ширина строки: строка с найденным совпадением должна вмещать repl
    let i = buf.indexOf(Buffer.from(e.probe, 'utf8')), fit = true, span = 0
    for (; i >= 0; i = buf.indexOf(Buffer.from(e.probe, 'utf8'), i + 1)) {
      const [a, b] = lineBounds(buf, i)
      span = Math.max(span, b - a)
      if (rb > b - a) fit = false
    }
    if (!fit) { bad.push(`${e.id} не помещается в ширину строки: нужно ${rb}, доступно ${span}: ${JSON.stringify(e.probe)}`); continue }
    if (e.repl.includes(e.probe)) { bad.push(`${e.id} repl содержит сам зонд, verify решит, что он не исчез`); continue }
  } else {
    if (rb > pb) { bad.push(`${e.id} не помещается: нужно ${rb}, доступно ${pb}: ${JSON.stringify(e.probe)}`); continue }
  }
  // Новые якоря не должны дублировать уже имеющиеся в профиле зонды (дубли пропускаются для удобства повторных итераций по одному профилю)
  const dup = [profile.sentencePatches, profile.fixedPatches, profile.linePatches]
    .some((l) => (l || []).some((p) => p.probe === e.probe))
  if (dup) { skippedDup++; continue }
  // oldProbe должен присутствовать в knownGone
  if (e.oldProbe && !(profile.verify.knownGone || []).some((g) => (typeof g === 'string' ? g : g.probe) === e.oldProbe)) {
    bad.push(`${e.id} oldProbe отсутствует в knownGone: ${JSON.stringify(e.oldProbe)}`)
    continue
  }
  // Одна замена перезаписывает всю строку; две записи на одной строке затрут друг друга, их нужно объединить в одну
  if (e.kind === 'line') {
    let i = buf.indexOf(Buffer.from(e.probe, 'utf8'))
    for (; i >= 0; i = buf.indexOf(Buffer.from(e.probe, 'utf8'), i + 1)) {
      const [a, b] = lineBounds(buf, i)
      const key = a + '-' + b
      if (lineSeen.has(key) && lineSeen.get(key) !== e.id) {
        bad.push(`${e.id} и ${lineSeen.get(key)} попадают на одну строку, объедините в одну запись`)
      } else lineSeen.set(key, e.id)
    }
    if (bad.length && bad[bad.length - 1].startsWith(String(e.id) + ' ')) continue
  }
  ok.push(e)
}

console.log(`Принято ${ok.length}/${ENTRIES.length} (уже есть в профиле, пропущено ${skippedDup})`)
for (const b of bad) console.log('  ✗ ' + b)
if (bad.length) { console.log('\nЕсть некорректные записи, сначала исправьте таблицу'); process.exit(1) }

const { profile: next, skipped } = applyAccepted(profile, ok)
next.verify.mustVanish = [...new Set(next.verify.mustVanish)]
next.stats.entries = (next.blockReplacement ? 1 : 0) + next.sentencePatches.length + next.fixedPatches.length + next.linePatches.length
next.stats.dead = (next.verify.knownGone || []).length + (next.stats.blockFit?.ok ? 0 : 1)
next.stats.alive = next.stats.entries - next.stats.dead
next.stats.coverage = next.stats.alive / Math.max(1, next.stats.entries)
console.log(`Принято ${ok.length} записей (пропущено дублей ${skipped.length})  Записей: ${next.stats.entries}, покрытие: ${next.stats.coverage.toFixed(3)}`)

if (!apply) { console.log('пробный прогон (dry-run); добавьте --apply для записи профиля'); process.exit(0) }
saveProfile(path, next)
writeJson(path, next)
console.log('Профиль записан в ' + path)
