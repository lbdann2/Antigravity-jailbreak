// Перепаковка app.asar: узлы unpacked переносятся без изменений, offset выделяется только для содержимого, и пересчитывается integrity изменённых файлов.
//
// Железные правила (ревью S1/S2):
//  - отсчитывать только от оригинала, не перепаковывать повторно уже перепакованный артефакт
//  - для записей unpacked не выделять offset и не копировать payload (payload остаётся в app.asar.unpacked/)
//  - после записи обязательно пройти 4 проверки хоста из verify, иначе запись на диск запрещена
import { createHash } from 'node:crypto'
import { AsarError } from './read.mjs'

const ALIGN = 4
const align4 = (n) => Math.ceil(n / ALIGN) * ALIGN

/** Поблочная integrity (с сохранением исходного blockSize) — точность выше, чем при отбрасывании всего блока */
export function integrityOf(data, blockSize = 4194304) {
  const bs = blockSize > 0 ? blockSize : 4194304
  const blocks = []
  for (let i = 0; i < data.length; i += bs) {
    blocks.push(createHash('sha256').update(data.subarray(i, i + bs)).digest('hex'))
  }
  if (!blocks.length) blocks.push(createHash('sha256').update(Buffer.alloc(0)).digest('hex'))
  return {
    algorithm: 'SHA256',
    hash: createHash('sha256').update(data).digest('hex'),
    blockSize: bs,
    blocks,
  }
}

/** Перестраивает дерево из таблицы записей. overrides: path -> Buffer (перезаписанное содержимое) */
export function buildTree(asar, overrides = new Map()) {
  const tree = { files: {} }
  const placed = []
  const paths = asar.entries.map((e) => e.path).sort()

  for (const path of paths) {
    const e = asar.entries.find((x) => x.path === path)
    const parts = path.split('/').filter(Boolean)
    let dir = tree
    for (let i = 0; i < parts.length - 1; i++) {
      dir.files[parts[i]] ||= { files: {} }
      dir = dir.files[parts[i]]
    }
    const leaf = parts[parts.length - 1]

    if (e.unpacked) {
      // Перенос без изменений: сохраняем только size / unpacked / integrity
      dir.files[leaf] = e.integrity
        ? { size: e.size, unpacked: true, integrity: e.integrity }
        : { size: e.size, unpacked: true }
      continue
    }

    const body = overrides.has(path) ? overrides.get(path) : readBody(asar, e)
    const node = { size: body.length }
    // Сохранение точности integrity: для изменённых пересчитываем по исходному blockSize, неизменённые переносим как есть
    if (overrides.has(path)) node.integrity = integrityOf(body, e.integrity?.blockSize)
    else if (e.integrity) node.integrity = e.integrity
    dir.files[leaf] = node
    placed.push({ leaf: node, body })
  }
  return { tree, placed }
}

function readBody(asar, e) {
  const start = asar.dataStart + e.offset
  return asar.buf.subarray(start, start + e.size)
}

/** Упаковка: возвращает Buffer. Порядок placed соответствует порядку сегмента данных (уже отсортировано по path) */
export function packAsar(asar, overrides = new Map()) {
  const { tree, placed } = buildTree(asar, overrides)
  let cursor = 0
  for (const p of placed) {
    cursor = align4(cursor)
    p.leaf.offset = String(cursor)
    cursor += p.body.length
  }
  const json = JSON.stringify(tree)
  const jsonLen = Buffer.byteLength(json)
  const payloadAligned = align4(4 + jsonLen)
  const headerTotal = payloadAligned + 4
  const dataStart = 8 + headerTotal
  const total = align4(dataStart + cursor)
  const out = Buffer.alloc(total, 0)
  out.writeUInt32LE(4, 0)
  out.writeUInt32LE(headerTotal, 4)
  out.writeUInt32LE(payloadAligned, 8)
  out.writeUInt32LE(jsonLen, 12)
  out.write(json, 16, 'utf8')
  let c = 0
  for (const p of placed) {
    c = align4(c)
    p.body.copy(out, dataStart + c)
    c += p.body.length
  }
  return { buf: out, packedCount: placed.length, unpackedCount: asar.unpacked.length, dataStart }
}

export function assertCanPack(asar) {
  if (!asar?.header || !asar?.entries?.length) throw new AsarError('nothing-to-pack')
  if (asar.unpacked.some((e) => e.offset !== null)) throw new AsarError('unpacked-has-offset')
}
