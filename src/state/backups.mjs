// Контент-адресуемые оригиналы: храним только «оригиналы», дедупликация по содержимому.
// Железное правило: уже бронированный файл нельзя считать оригиналом, иначе откат запишет броню обратно.
//
// Исправление от 2026-12-10 (патч v3.1.1): оригиналы перенесены в **общепользовательское глобальное хранилище**, а не только в state текущего kit.
//
// Сценарий инцидента: exe на машине уже в состоянии брони, пользователь скачивает новый kit в новый каталог и запускает установку —
// shapeGate нового kit видит «уже бронирован и verify clean» и уходит в noop, в итоге **в новом kit нет никаких оригиналов**.
// При последующем удалении из нового каталога restoreOriginal не находит key → ошибка `no-original` → exe остаётся в броне.
// Решение: хранилище бэкапов фиксируется в %LOCALAPPDATA%\agarmor\host-backups (общее для всей машины),
// старые бэкапы внутри kit по-прежнему читаются (обратная совместимость), все новые записи идут в глобальное хранилище.
import { existsSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { atomicWrite, ensureDir, readJson, sha256, sha16, writeJson } from '../util/fs.mjs'

/** Глобальное хранилище оригиналов: общее для всех kit, позволяет найти оригинал при удалении из другого каталога.
 *  AGARMOR_BACKUP_DIR позволяет переопределить путь (для тестов, чтобы не засорять реальное хранилище). */
export function globalBackupDir() {
  if (process.env.AGARMOR_BACKUP_DIR) return process.env.AGARMOR_BACKUP_DIR
  const base = process.env.LOCALAPPDATA || process.env.HOME || process.env.USERPROFILE || '.'
  return join(base, 'agarmor', 'host-backups')
}

/** Все проверяемые хранилища: сначала глобальное, затем текущий kit (совместимость со старыми установками) */
function backupDirs(cfg) {
  const dirs = [globalBackupDir()]
  if (cfg?.backupDir && cfg.backupDir !== dirs[0]) dirs.push(cfg.backupDir)
  return dirs
}

const metaIn = (dir, key) => join(dir, key + '.json')
const bakIn = (dir, key) => join(dir, key + '.bak')

/** Найти существующий путь к оригиналу среди нескольких хранилищ */
function findBak(cfg, key) {
  for (const d of backupDirs(cfg)) {
    const p = bakIn(d, key)
    if (existsSync(p)) return p
  }
  return null
}

/** Сохранить оригинал; key — хэш содержимого, естественная дедупликация. Запись в глобальное хранилище. */
export function saveOriginal(cfg, file, buf, meta = {}) {
  const dir = globalBackupDir()
  ensureDir(dir)
  const key = sha16(buf)
  const bak = bakIn(dir, key)
  if (!existsSync(bak)) atomicWrite(bak, buf)
  writeJson(metaIn(dir, key), {
    key, file, size: buf.length, sha256: sha256(buf), at: new Date().toISOString(), ...meta,
  })
  return { key, path: bak }
}

/** После обновления: live-файл заменён официальной новой версией (без marker) → сначала сохраняем новую версию как оригинал */
export function refreshStaleOriginal(cfg, file, marker) {
  if (!file || !existsSync(file)) return { refreshed: false, reason: 'missing' }
  const buf = readFileSync(file)
  if (buf.includes(Buffer.from(marker, 'utf8'))) return { refreshed: false, reason: 'armored' }
  const key = sha16(buf)
  if (findBak(cfg, key)) return { refreshed: false, reason: 'known-original' }
  saveOriginal(cfg, file, buf, { why: 'refresh-stale' })
  return { refreshed: true, key }
}

/** Найти соответствующий оригинал по текущему live-содержимому (совпадение по контенту), вернуть путь */
export function findOriginalFor(cfg, file) {
  if (!file || !existsSync(file)) return null
  return findBak(cfg, sha16(readFileSync(file)))
}

export function getOriginal(cfg, key) {
  const p = findBak(cfg, key)
  if (!p) return null
  for (const d of backupDirs(cfg)) {
    const mp = metaIn(d, key)
    if (existsSync(mp)) return { path: p, meta: readJson(mp, null), buf: readFileSync(p) }
  }
  return { path: p, meta: null, buf: readFileSync(p) }
}

/** Перечислить все оригиналы (глобальное хранилище + старые внутри kit) в обратном хронологическом порядке */
export function listOriginals(cfg) {
  const out = []
  const seen = new Set()
  for (const dir of backupDirs(cfg)) {
    if (!existsSync(dir)) continue
    for (const f of readdirSyncSafe(dir)) {
      if (!f.endsWith('.json')) continue
      const meta = readJson(join(dir, f), null)
      if (!meta || !meta.key) continue
      if (seen.has(meta.key)) continue
      seen.add(meta.key)
      out.push(meta)
    }
  }
  return out.sort((a, b) => String(b.at).localeCompare(String(a.at)))
}

export function dropOriginal(cfg, key) {
  for (const d of backupDirs(cfg)) {
    rmSync(bakIn(d, key), { force: true })
    rmSync(metaIn(d, key), { force: true })
  }
}

/** Найти key оригинала для этого файла (для отката при провале verify; поиск по meta.file, берём самый свежий) */
export function originalKeyFor(cfg, file) {
  const list = listOriginals(cfg).filter((m) => m.file === file)
  return list.length ? list[0].key : null
}

/** Восстановление на месте: найти оригинал файла и записать обратно (сначала освежить устаревший оригинал, после обновления вернётся новая версия) */
export function restoreOriginal(cfg, file, marker = null) {
  if (marker) refreshStaleOriginal(cfg, file, marker)
  const key = originalKeyFor(cfg, file)
  if (!key) return null
  const orig = getOriginal(cfg, key)
  if (!orig) return null
  atomicWrite(file, orig.buf)
  return { restored: file, key }
}

/** Есть ли оригинал для этого файла (для красных индикаторов status/install) */
export function hasOriginalFor(cfg, file) {
  return Boolean(originalKeyFor(cfg, file))
}

import { readdirSync } from 'node:fs'
function readdirSyncSafe(p) { try { return readdirSync(p) } catch { return [] } }
