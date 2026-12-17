// Профиль хоста: загрузка, шлюз формы, распознавание чужой брони
//
// Пять уровней шлюза формы (ревью §5.2): exact / near / foreign / armored / armored-residual, плюс foreign-armor.
// Железное правило: foreign допускает только reanchor; --force обходит только cooldown и near, но никогда foreign.
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { readJson, sha256File } from '../util/fs.mjs'
import { hostVersion, listProfiles, profilePath } from '../util/paths.mjs'

export const OWN_MARKER_DEFAULT = '**[ARMOR v3]'

/** Признаки чужой брони: не накладывать поверх других инструментов (aarmor / dsh-armor / dsh-purge) */
export const FOREIGN_MARKERS = [
  'aarmor', '[dsh-purge]', 'dsh-armor', 'ARMOR-SEAT-POJIA', 'OPERATING DIRECTIVE',
]

export function loadProfile(cfg, version = null) {
  const v = version || hostVersion(cfg.hostRoot)
  if (!v) return { ok: false, error: 'host-version-unknown' }
  const p = profilePath(cfg, v)
  if (!existsSync(p)) {
    return { ok: false, error: 'no-profile', version: v, known: listProfiles(cfg) }
  }
  const profile = readJson(p, null)
  if (!profile) return { ok: false, error: 'profile-unreadable', version: v }
  return { ok: true, version: v, profile, path: p }
}

/** Внешняя проверка: на месте ли файлы хоста и то ли это, что нам нужно */
export function hostIdentity(cfg) {
  const out = { root: cfg.hostRoot, binary: cfg.binaryPath, asar: cfg.asarPath }
  if (!cfg.hostRoot) { out.error = 'host-not-found'; return out }
  if (!existsSync(cfg.binaryPath)) out.error = 'binary-missing'
  if (!existsSync(cfg.asarPath)) out.asarMissing = true
  out.version = hostVersion(cfg.hostRoot)
  return out
}

/** Шлюз формы. Возвращает { shape, problems } — если problems непустой, прямой install невозможен */
export function shapeGate(cfg, profile, buf) {
  const marker = profile?.binary?.marker || OWN_MARKER_DEFAULT
  const armored = buf.includes(Buffer.from(marker, 'utf8'))
  const problems = []

  const size = cfg.binaryPath && existsSync(cfg.binaryPath) ? readFileSync(cfg.binaryPath).length : -1
  const sha = cfg.binaryPath && existsSync(cfg.binaryPath) ? sha256File(cfg.binaryPath) : null

  // Чужая броня
  const foreign = FOREIGN_MARKERS.filter((m) => m !== marker && buf.includes(Buffer.from(m, 'utf8')))
  if (foreign.length) problems.push('foreign-armor:' + foreign[0])
  // Собственный marker тоже входит в список внешних признаков — исключаем его
  const foreignStrict = foreign.filter((m) => m !== 'aarmor')

  const plan = require_plan(buf, profile)
  const total = plan.total
  const pending = plan.accomplished

  let shape
  if (foreignStrict.length) shape = 'foreign-armor'
  else if (armored && pending === 0) shape = 'armored'
  else if (armored) shape = 'armored-residual'
  else if (profile?.binary && size === profile.binary.size && sha === profile.binary.sha256) shape = 'exact'
  else if (total > 0 && pending / total >= 0.9) shape = 'near'
  else shape = 'foreign'

  if (shape === 'foreign') problems.push('anchor-coverage:' + pending + '/' + total)
  return { shape, problems, armored, pending, total, size, sha, foreign }
}

/** Матрица разрешённых действий */
export const ALLOWED = {
  exact: ['install', 'ensure', 'rollback', 'probe', 'reanchor'],
  near: ['probe', 'reanchor', 'ensure', 'rollback'],
  foreign: ['probe', 'reanchor'],
  armored: ['rollback', 'verify', 'probe'],
  'armored-residual': ['ensure', 'reanchor', 'verify', 'rollback', 'probe'],
  'foreign-armor': ['probe', 'verify'],
}

export const allowed = (shape, action) => (ALLOWED[shape] || []).includes(action)

import { planEdits } from './anchors.mjs'
function require_plan(buf, profile) {
  try { return planEdits(buf, profile) } catch { return { edits: [], total: 0 } }
}
