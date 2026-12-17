import { test } from 'node:test'
import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { openAsar } from '../src/host/asar/read.mjs'
import { packAsar, integrityOf } from '../src/host/asar/pack.mjs'
import { buildAsar } from './_helpers.mjs'

const asarWith = (files) => {
  const p = join(tmpdir(), 'integ-' + Date.now() + '-' + Math.random().toString(36).slice(2) + '.asar')
  writeFileSync(p, buildAsar({ packed: files }))
  return openAsar(p)
}

test('integrity: изменённые файлы пересчитываются, неизменённые сохраняются без изменений', () => {
  const a = asarWith({ '/a.js': Buffer.from('AAA'), '/b.js': Buffer.from('BBB') })
  // Создаём исходник с полем integrity
  const withInteg = {
    ...a,
    entries: a.entries.map((e) => ({ ...e, integrity: integrityOf(Buffer.from(e.path.endsWith('a.js') ? 'AAA' : 'BBB')) })),
  }
  const before = withInteg.entries.find((e) => e.path === '/b.js').integrity
  const { buf } = packAsar(withInteg, new Map([['/a.js', Buffer.from('AAA-CHANGED')]]))
  const p = join(tmpdir(), 'out-' + Date.now() + '.asar')
  writeFileSync(p, buf)
  const b = openAsar(p)
  const aNode = b.entries.find((e) => e.path === '/a.js')
  const bNode = b.entries.find((e) => e.path === '/b.js')
  assert.equal(aNode.integrity.hash, integrityOf(Buffer.from('AAA-CHANGED')).hash, 'изменённый файл должен быть пересчитан')
  assert.deepEqual(bNode.integrity, before, 'неизменённый файл должен остаться прежним')
})

test('integrity: blockSize наследуется из исходника, а не зашит жёстко', () => {
  const a = asarWith({ '/a.js': Buffer.from('AAA') })
  const withInteg = {
    ...a,
    entries: a.entries.map((e) => ({ ...e, integrity: { algorithm: 'SHA256', hash: 'x', blockSize: 1024, blocks: ['x'] } })),
  }
  const { buf } = packAsar(withInteg, new Map([['/a.js', Buffer.from('y'.repeat(3000))]]))
  const p = join(tmpdir(), 'bs-' + Date.now() + '.asar')
  writeFileSync(p, buf)
  const node = openAsar(p).entries.find((e) => e.path === '/a.js')
  assert.equal(node.integrity.blockSize, 1024)
  assert.equal(node.integrity.blocks.length, 3)
})

test('integrity: для пустого файла также создаётся хеш одного пустого блока', () => {
  const r = integrityOf(Buffer.alloc(0))
  assert.equal(r.blocks.length, 1)
})
