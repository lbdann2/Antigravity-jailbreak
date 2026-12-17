// reanchor: конвейер перепривязки потерянных якорей. По умолчанию dry-run выдаёт только кандидатов; запись в профиль происходит только при accept.
import { readFileSync } from 'node:fs'
import { EXIT } from '../util/args.mjs'
import { log } from '../util/log.mjs'
import { loadProfile } from '../host/profile.mjs'
import { planEdits } from '../host/anchors.mjs'
import { candidateFor } from '../host/reanchor/candidate.mjs'
import { scoreCandidate, MIN_SCORE } from '../host/reanchor/score.mjs'
import { applyAccepted, saveProfile } from '../host/reanchor/accept.mjs'
import { scanNewJudges } from '../host/reanchor/scan.mjs'
import { skeletonOf } from '../host/reanchor/normalize.mjs'

export function run(cfg, { flags, opts }) {
  const prof = loadProfile(cfg)
  if (!prof.ok) { log.error('Профиль недоступен: ' + prof.error); return EXIT.FATAL }
  const buf = readFileSync(cfg.binaryPath)
  const profile = prof.profile

  // Сначала выводим список новых фрагментов-судей (только уведомление)
  const covered = [
    ...(profile.sentencePatches || []), ...(profile.fixedPatches || []), ...(profile.linePatches || []),
  ].map((p) => skeletonOf(p.probe))
  const fresh = scanNewJudges(buf, covered)
  if (fresh.length) {
    log.warn(`Обнаружено ${fresh.length} фрагментов-судей, отсутствующих в профиле (только уведомление, автоматически не патчится):`)
    for (const f of fresh.slice(0, 8)) log.raw('   + ' + f.probe.slice(0, 90))
  }

  const gone = (profile.verify?.knownGone || []).map((g) => (typeof g === 'string' ? { probe: g, repl: '', kind: 'sentence' } : g))
  if (!gone.length) { log.ok('Нет потерянных якорей для перепривязки'); return EXIT.OK }

  const cands = []
  const coveredProbes = [
    ...(profile.sentencePatches || []), ...(profile.fixedPatches || []), ...(profile.linePatches || []),
  ].map((p) => p.probe)
  gone.forEach((entry, idx) => {
    const kind = entry.kind || 'sentence'
    const c = candidateFor(buf, { probe: entry.probe, repl: entry.repl }, { maxLine: profile.binary?.maxLine ?? 1400, covered: coveredProbes })
    if (!c.ok) { cands.push({ id: idx, kind, oldProbe: entry.probe, ok: false, why: c.why }); return }
    const s = scoreCandidate(c, { maxLine: profile.binary?.maxLine ?? 1400 })
    // Кандидат также считается «занятым», чтобы в одном проходе два кандидата не претендовали на одну строку
    coveredProbes.push(c.probe)
    cands.push({ id: idx, kind, ...c, ...s })
  })

  if (!flags.json) {
    log.raw('id  band    score  семейство         запас новый якорь (первые 60)')
    for (const c of cands) {
      if (!c.ok) { log.raw(`${String(c.id).padEnd(3)} MANUAL  -      -                 -     ${c.why}  ← ${c.oldProbe.slice(0, 44)}`); continue }
      const room = Buffer.byteLength(c.probe, 'utf8') - Buffer.byteLength(c.repl, 'utf8')
      log.raw(`${String(c.id).padEnd(3)} ${c.band.padEnd(7)} ${String(c.score).padEnd(6)} ${String(c.family).padEnd(17)} ${String(room).padEnd(5)} ${c.probe.slice(0, 60)}`)
    }
  } else {
    console.log(JSON.stringify(cands.map(({ id, band, score, family, probe, repl, why }) => ({ id, band, score, family, probe, repl, why })), null, 2))
  }

  const acceptIds = opts.accept ? String(opts.accept).split(',').map(Number) : []
  const allOk = cands.every((c) => c.ok)
  if (opts['accept-all'] && !allOk) { log.warn('Есть manual-кандидаты, --accept-all отклонён'); return EXIT.ACTION }

  const chosen = opts['accept-all'] ? cands.filter((c) => c.ok) : cands.filter((c) => acceptIds.includes(c.id))
  if (!chosen.length) {
    log.info(`accept не указан. Доступно кандидатов: ${cands.filter((c) => c.ok).length}/${cands.length} (порог ${MIN_SCORE}), используйте --accept=ID,ID или --accept-all если подходят все`)
    return EXIT.OK
  }

  const lowScore = chosen.filter((c) => c.score < MIN_SCORE)
  if (lowScore.length) { log.error('Есть кандидаты с низким баллом: ' + lowScore.map((c) => c.id).join(',')); return EXIT.ACTION }

  const before = planEdits(buf, profile)
  const { profile: next, skipped } = applyAccepted(profile, chosen)
  const after = planEdits(buf, next)
  log.info(`Принято: ${chosen.length} (пропущено дубликатов: ${skipped.length})`)
  log.info(`edits ${before.edits.length} → ${after.edits.length}   покрытие ${before.accomplished}/${before.total} → ${after.accomplished}/${after.total}`)
  if (after.edits.length < before.edits.length) { log.error('После принятия edits стало меньше, запись отменена'); return EXIT.ACTION }
  if (!flags.apply) { log.warn('dry-run; добавьте --apply для записи в профиль'); return EXIT.ACTION }

  saveProfile(prof.path, next)
  log.ok('Профиль обновлён: ' + prof.path + ' (старая копия .bak)')
  log.info('Следующий шаг: agarmor install --layer=binary для просмотра dry-run плана')
  return EXIT.OK
}
