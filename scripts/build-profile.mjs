// build-profile: построение профиля по замерам текущего хоста (только чтение хоста)
//
// Вход: последняя эталонная таблица profiles/_carried/<версия>.json (по умолчанию берётся максимальная версия,
//       либо можно указать --from=<версия>; сама таблица берётся из профиля предыдущего поколения — не создавайте профиль ручной правкой таблицы)
// Выход: profiles/hosts/<version>/profile.json
//
// Дисциплина эволюции версий: новая версия всегда строится от «профиля предыдущей версии», а не от более старых таблиц —
// некоторые якоря в старых таблицах уже правились вручную в прошлой версии, и старт со старой таблицы полностью уничтожит ручные правки.
//
// Что делает: считает sha/size, подсчитывает вхождения каждого якоря, оставляет живые якоря, записывает мёртвые в verify.knownGone,
// проверяет, помещается ли блочный патч в 2.36, и сверяет, можно ли всё ещё найти модуль asar defaults.
// Чего не делает: не переякоривает (это делает reanchor на этапе S4), не модифицирует хост.
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { loadConfig, profilePath, ROOT } from '../src/util/paths.mjs'
import { ensureDir, readJson, sha256, sha256File, writeJson } from '../src/util/fs.mjs'
import { countOccurrences, equalLength } from '../src/util/bytes.mjs'
import { blockFit } from '../src/host/anchors.mjs'
import { openAsar, findByContent, readEntry } from '../src/host/asar/read.mjs'
import { log } from '../src/util/log.mjs'
import { asarVersion, hostVersion } from '../src/util/paths.mjs'
import { constantsOf } from '../src/host/asar/rewrite.mjs'
import { getOriginal, originalKeyFor } from '../src/state/backups.mjs'

const cfg = loadConfig()
const carriedFile = pickCarried()

// --from=<версия> задаёт эталонную таблицу; иначе берётся максимальная версия из _carried
function pickCarried() {
  const dir = join(ROOT, 'profiles', '_carried')
  const arg = (process.argv.slice(2).find((a) => a.startsWith('--from=')) || '').split('=')[1]
  if (arg) return join(dir, arg + '.json')
  let best = null
  try {
    for (const n of readdirSync(dir)) {
      if (!n.endsWith('.json')) continue
      const v = n.slice(0, -5)
      if (!best || cmpVer(v, best) > 0) best = v
    }
  } catch { /* Если каталог не существует, ниже будет выведена ошибка */ }
  return best ? join(dir, best + '.json') : join(dir, 'none.json')
}

function cmpVer(a, b) {
  const pa = a.split('.').map(Number), pb = b.split('.').map(Number)
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] || 0) - (pb[i] || 0)
    if (d) return d
  }
  return 0
}

if (!cfg.hostRoot) { log.error('host not found'); process.exit(2) }
if (!existsSync(carriedFile)) { log.error('carried table missing: ' + carriedFile); process.exit(2) }

const binary = readFileSync(cfg.binaryPath)

// При пересборке профиля на машине с уже установленной бронёй зондов в live-бинарнике уже нет — всегда строим по оригиналу
const liveMarker = (readJson(profilePath(cfg, hostVersion(cfg.hostRoot) || 'x'), {}) || {}).binary?.marker || '**[ARMOR v3]'
const origKey = originalKeyFor(cfg, cfg.binaryPath)
const orig = origKey ? getOriginal(cfg, origKey) : null
const armored = binary.includes(Buffer.from(liveMarker, 'utf8'))
const buf = armored && orig ? orig.buf : binary
if (armored) log.info(orig ? 'бинарник уже с бронёй → строим профиль по оригиналу' : 'бинарник уже с бронёй, но оригинал не найден → принудительно строим по live (все якоря будут мёртвыми)')

const carried = readJson(carriedFile, null)
const carriedVersion = carriedFile.replace(/\\/g, '/').split('/').pop().replace(/\.json$/, '')
const version = hostVersion(cfg.hostRoot)
if (!version) { log.error('cannot read host version'); process.exit(2) }

const alive = []
const gone = []
const classify = (kind, list) => {
  const keep = []
  for (const p of list || []) {
    const n = countOccurrences(buf, p.probe)
    if (n > 0) { keep.push(p); alive.push({ kind, probe: p.probe.slice(0, 60) }) }
    else { gone.push({ kind, probe: p.probe, repl: p.repl }) }
  }
  return keep
}

const sentencePatches = classify('sentence', carried.sentencePatches)
const fixedPatches = classify('fixed', carried.fixedPatches)
const linePatches = classify('line', carried.linePatches)

// Межстрочные якоря (на уровне предложений переносы строк схлопываются): помечаем и передаём в reanchor
const crossLine = sentencePatches.filter((p) => p.probe.includes('\n')).map((p) => p.probe.slice(0, 60))

const bf = carried.blockReplacement
  ? blockFit(buf, carried.blockReplacement)
  : { ok: false, why: 'none' }

// asar: поиск модуля defaults + запись исходных значений констант
const asar = openAsar(cfg.asarPath)
const spec = carried.asar?.defaultsModule || { mustContain: ['LS_CLOUD_CODE_ENDPOINT', '--cloud_code_endpoint'], maxCandidates: 2 }
const hits = findByContent(asar, spec.mustContain, { maxCandidates: spec.maxCandidates + 1 })
const modText = hits.length === 1 ? readEntry(asar, hits[0]).toString('utf8') : null
const consts = modText ? constantsOf(modText) : []

const equipped = [...sentencePatches, ...fixedPatches, ...linePatches]
const survives = equipped.filter((p) => equalLength(p.probe, p.repl) !== null).length

const profile = {
  hostVersion: version,
  builtFromSha: sha256(buf),
  builtAt: new Date().toISOString(),
  origin: { carriedFrom: carriedVersion, reanchored: false, note: `S1 carried from ${carriedVersion}; на этапе S4 необходимо переякорить мёртвых якорей: ${gone.length}` },
  binary: {
    relative: cfg.host.binary,
    size: buf.length,
    sha256: sha256File(cfg.binaryPath),
    maxLine: carried.binary?.maxLine ?? 1400,
    marker: carried.binary?.marker || '**[ARMOR v3]',
  },
  asar: {
    relative: cfg.host.asar,
    size: asar.size,
    sha256: sha256File(cfg.asarPath),
    unpackedCount: asar.unpacked.length,
    defaultsModule: {
      mustContain: spec.mustContain,
      maxCandidates: spec.maxCandidates,
      resolved: hits.length === 1 ? hits[0] : null,
      candidateHits: hits,
      originalConstants: consts,
    },
  },
  blockReplacement: bf.ok ? carried.blockReplacement : (carried.blockReplacement || null),
  sentencePatches,
  fixedPatches,
  linePatches,
  verify: {
    mustVanish: equipped.map((p) => p.probe),
    knownGone: gone,
  },
  stats: {
    entries: (carried.sentencePatches?.length || 0) + (carried.fixedPatches?.length || 0) + (carried.linePatches?.length || 0) + (carried.blockReplacement ? 1 : 0),
    alive: alive.length + (bf.ok ? 1 : 0),
    dead: gone.length + (bf.ok ? 0 : 1),
    fitOk: survives,
    crossLineAnchors: crossLine,
    blockFit: bf,
    coverage: null,
  },
}
profile.stats.coverage = ((alive.length + (bf.ok ? 1 : 0)) / Math.max(1, profile.stats.entries))

const out = profilePath(cfg, version)
ensureDir(join(out, '..'))
writeJson(out, profile)

log.ok('profile written: ' + out)
log.info(`  version=${version} binary=${profile.binary.size}B живых_якорей=${alive.length} мёртвых_якорей=${gone.length} блок=${bf.ok ? 'fit ' + bf.span + 'B' : bf.why}`)
log.info(`  asar=${asar.size}B unpacked=${asar.unpacked.length} defaults=${hits.length === 1 ? hits[0] : 'AMBIGUOUS(' + hits.length + ')'} consts=${consts.length}`)
if (crossLine.length) log.warn('  межстрочных якорей: ' + crossLine.length + ' (на уровне предложений переносы схлопываются; требуется reanchor или переход на построчный уровень)')
if (!bf.ok) log.warn('  блочный патч недоступен: ' + bf.why + (bf.need ? ` (требуется ${bf.need}B, span ${bf.span}B)` : ''))
