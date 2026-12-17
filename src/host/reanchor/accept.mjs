// Переякорение · Принятие: запись обратно в профиль (старое уходит в knownGone для учёта, новое — в таблицу и добавляется в mustVanish)
import { existsSync } from 'node:fs'
import { copyAtomic, writeJson } from '../../util/fs.mjs'

export function applyAccepted(profile, accepted) {
  const next = JSON.parse(JSON.stringify(profile))
  next.sentencePatches ||= []
  next.fixedPatches ||= []
  next.linePatches ||= []
  next.verify ||= { mustVanish: [], knownGone: [] }
  next.verify.mustVanish ||= []
  next.verify.knownGone ||= []

  const skipped = []
  for (const c of accepted) {
    // Каждая категория на своё место: fixed — в fixedPatches (проход B), только line — в linePatches, остальное — на уровень фраз
    const target = c.kind === 'line' ? next.linePatches
      : c.kind === 'fixed' ? (next.fixedPatches ||= [])
        : next.sentencePatches
    if (target.some((p) => p.probe === c.probe)) { skipped.push({ id: c.id, why: 'duplicate' }); continue }
    target.push({ probe: c.probe, repl: c.repl })
    next.verify.mustVanish.push(c.probe)
  }

  // Старый якорь после переякорения убираем из knownGone (у него снова есть хозяин)
  const acceptedOld = new Set(accepted.map((c) => c.oldProbe))
  next.verify.knownGone = next.verify.knownGone.filter((g) => !acceptedOld.has(typeof g === 'string' ? g : g.probe))
  next.origin = { ...(next.origin || {}), reanchored: true, at: new Date().toISOString() }
  return { profile: next, skipped }
}

export function saveProfile(path, profile) {
  if (existsSync(path)) copyAtomic(path, path + '.bak')
  writeJson(path, profile)
  return path
}
