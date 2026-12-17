// Аудит бинарного слоя: marker + mustVanish (должно исчезнуть) + knownGone (для учёта, без ошибки) + изменения только в ожидаемых диапазонах
import { existsSync, readFileSync } from 'node:fs'
import { countOccurrences, diffRanges, changesWithin, applyEdits } from '../util/bytes.mjs'
import { OWN_MARKER_DEFAULT } from './profile.mjs'
import { scanGuidelines } from '../layers/guidelines.mjs'

export function verifyBinary(cfg, profile, { path = null, planned = null } = {}) {
  const p = path || cfg.binaryPath
  if (!p || !existsSync(p)) return { exists: false, clean: false, reasons: ['binary-missing'] }
  const buf = readFileSync(p)
  const marker = Buffer.from(profile?.binary?.marker || OWN_MARKER_DEFAULT, 'utf8')
  const armored = buf.includes(marker)
  const mustVanish = profile?.verify?.mustVanish || []
  const knownGone = (profile?.verify?.knownGone || []).map((g) => (typeof g === 'string' ? g : g.probe))

  const stillThere = mustVanish.filter((s) => countOccurrences(buf, s) > 0)
  const goneButListed = mustVanish.filter((s) => countOccurrences(buf, s) === 0)
  const knownGoneBack = knownGone.filter((s) => countOccurrences(buf, s) > 0)

  const reasons = []
  if (!armored) reasons.push('marker-missing')
  // Очистка официальных правил: при наличии брони остатков быть не должно (без брони не проверяем)
  if (armored) {
    const gd = scanGuidelines(buf)
    if (!gd.clean) reasons.push('guidelines-present:' + JSON.stringify(gd.sentencesLeft) + ',tpl=' + gd.templatesLeft)
  }
  for (const s of stillThere) reasons.push('mustVanish-still-present:' + s.slice(0, 40))
  for (const s of knownGoneBack) reasons.push('knownGone-reappeared:' + s.slice(0, 40))
  if (mustVanish.length === 0) reasons.push('mustVanish-empty')

  // Изменения только в ожидаемых диапазонах (проверяется при наличии плана): воспроизводим план на оригинале и сравниваем с live
  let outside = []
  if (planned?.edits?.length && planned?.original instanceof Buffer) {
    const { out } = applyEdits(planned.original, planned.edits)
    const d = diffRanges(planned.original, buf)
    if (!d.sameLength) reasons.push('length-changed')
    else outside = changesWithin(d, planned.edits)
    if (outside.length) reasons.push('changed-outside-plan:' + outside.length)
  }

  return {
    exists: true, armored, length: buf.length,
    mustVanish: { total: mustVanish.length, present: stillThere.length, listed_gone: goneButListed.length },
    knownGone: { total: knownGone.length, reappeared: knownGoneBack.length },
    outside, reasons, clean: reasons.length === 0,
  }
}
