// Четыре проверки хоста для asar (ревью S2): --apply разрешён только при прохождении всех
//  1) Самосогласованность dataStart (openAsar уже строго проверяет, здесь перепроверяем перепакованный артефакт)
//  2) Повторно прочитанный /package.json парсится, а версия совпадает с оригиналом
//  3) Количество записей unpacked совпадает с оригиналом, и каждая существует на диске
//  4) За исключением перезаписанных модулей, побайтовый хэш всех не-unpacked файлов совпадает с оригиналом
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { sha256 } from '../../util/fs.mjs'
import { openAsar, readEntry } from './read.mjs'

export function verifyPacked(original, packedPath, { host = null, hostRoot = null, overrides = new Map(), expectVersion = null } = {}) {
  const root = host || hostRoot
  const reasons = []
  const out = { ok: false, reasons }

  let packed
  try { packed = openAsar(packedPath) } catch (e) { reasons.push('open-failed:' + e.message); return out }
  out.stats = { packed: packed.packed.length, unpacked: packed.unpacked.length }

  // 1) Самосогласованность заголовка: openAsar уже проверил; дополнительно проверяем, что сегмент данных не выходит за границы
  if (packed.dataStart >= packed.size) reasons.push('dataStart-out-of-range')

  // 2) package.json
  const pkgBuf = readEntry(packed, '/package.json')
  let version = null
  if (!pkgBuf) reasons.push('package.json-missing')
  else {
    try { version = JSON.parse(pkgBuf.toString('utf8')).version ?? null } catch { reasons.push('package.json-unparsable') }
  }
  if (expectVersion && version && version !== expectVersion) reasons.push('version-changed:' + version)
  out.version = version

  // 3) Количество и наличие unpacked
  if (packed.unpacked.length !== original.unpacked.length) {
    reasons.push('unpacked-count:' + packed.unpacked.length + '/' + original.unpacked.length)
  }
  const missingOnDisk = []
  for (const e of packed.unpacked) {
    // На macOS это Resources/ (с заглавной), на Windows — resources/; проверяем оба варианта, не полагаясь на регистрозависимость ФС
    const cands = root
      ? ['Resources', 'resources'].map((d) => join(root, d, 'app.asar.unpacked', ...e.path.split('/').filter(Boolean)))
      : []
    const p = cands.find((c) => existsSync(c)) || cands[0] || null
    if (!p) { missingOnDisk.push(e.path); continue }
    if (!existsSync(p)) missingOnDisk.push(e.path)
  }
  if (missingOnDisk.length) reasons.push('unpacked-missing-on-disk:' + missingOnDisk.length)
  out.missingOnDisk = missingOnDisk.slice(0, 10)

  // 4) Побайтовое совпадение неперезаписанных файлов
  let mismatch = 0
  for (const e of original.packed) {
    if (overrides.has(e.path)) continue
    const before = readEntry(original, e.path)
    const after = readEntry(packed, e.path)
    if (!after || !before) { mismatch++; continue }
    if (sha256(before) !== sha256(after)) mismatch++
  }
  if (mismatch) reasons.push('bytes-changed:' + mismatch)
  out.mismatch = mismatch

  // Обратная проверка: не должно появиться лишних или пропасть существующих записей
  if (packed.entries.length !== original.entries.length) {
    reasons.push('entry-count:' + packed.entries.length + '/' + original.entries.length)
  }

  out.ok = reasons.length === 0
  return out
}
