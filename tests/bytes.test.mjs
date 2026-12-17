import { test } from 'node:test'
import assert from 'node:assert/strict'
import { applyEdits, collectEdits, diffRanges, equalLength, resolveOverlaps, changesWithin, countOccurrences } from '../src/util/bytes.mjs'
import { planEdits } from '../src/host/anchors.mjs'

test('равная длина: если не помещается — возвращает null, если помещается — дополняет пробелами', () => {
  assert.equal(equalLength('abc', 'abcd'), null)
  assert.equal(equalLength('abcd', 'ab').toString(), 'ab  ')
})

test('уровень предложений: многострочный якорь пропускается с указанием причины', () => {
  const buf = Buffer.from('aaa\nbbb\n')
  const r = collectEdits(buf, [{ probe: 'aaa\nbbb', repl: 'X' }], { mode: 'substring' })
  assert.equal(r.edits.length, 0)
  assert.ok(r.reasons.some((x) => x.startsWith('probe-has-newline')))
})

test('уровень строк: многострочный якорь применяется, а данные за пределами границ строк не затрагиваются', () => {
  const buf = Buffer.from('keep\naaa\nbbb\ntail\n')
  const r = collectEdits(buf, [{ probe: 'aaa\nbbb', repl: 'Z' }], { mode: 'line', maxLine: 1400 })
  assert.equal(r.edits.length, 1)
  const { out } = applyEdits(buf, r.edits)
  assert.equal(out.toString().split('\n')[0], 'keep')
  assert.equal(out.toString().split('\n').length, buf.toString().split('\n').length)
})

test('перекрытия: полностью вложенные отбрасываются, частично пересекающиеся обрезаются', () => {
  const r = resolveOverlaps([
    { from: 10, to: 30, repl: 'A' },
    { from: 15, to: 20, repl: 'B' },
    { from: 25, to: 40, repl: 'C' },
  ])
  assert.equal(r.dropped, 1)
  assert.equal(r.clipped, 1)
  assert.deepEqual(r.edits.map((e) => [e.from, e.to]), [[10, 25], [25, 40]])
})

test('diff: при изменении только одного участка changesWithin не фиксирует выхода за границы', () => {
  const a = Buffer.from('aaaaBBBBaaaa')
  const { out } = applyEdits(a, [{ from: 4, to: 8, repl: 'XX' }])
  const d = diffRanges(a, out)
  assert.equal(d.sameLength, true)
  assert.deepEqual(changesWithin(d, [{ from: 4, to: 8 }]), [])
})

test('planEdits: если блок не помещается, ошибка больше не замалчивается (report.block.why)', () => {
  const buf = Buffer.from('START\nmid\nEND\n')
  const profile = {
    binary: { maxLine: 1400 },
    blockReplacement: { startAnchor: 'START', endAnchor: 'END', replacement: 'X'.repeat(200) },
    sentencePatches: [{ probe: 'mid', repl: 'M' }],
    fixedPatches: [], linePatches: [],
    verify: { mustVanish: [] },
  }
  const plan = planEdits(buf, profile)
  assert.equal(plan.report.block.ok, false)
  assert.equal(plan.report.block.why, 'too-long')
  assert.equal(plan.edits.length, 1) // патч уровня предложений всё равно применяется
  assert.equal(plan.total, 2)
  assert.equal(plan.accomplished, 1)
})

test('planEdits: перекрытие блока и предложения корректно разрешается', () => {
  const buf = Buffer.from('ONEX\ntwo\nTHREEX\n')
  const profile = {
    binary: { maxLine: 1400 },
    blockReplacement: { startAnchor: 'ONEX', endAnchor: 'THREEX', replacement: 'A\nYY\nB' },
    sentencePatches: [{ probe: 'two', repl: 'ZZ' }],
    fixedPatches: [], linePatches: [],
  }
  const plan = planEdits(buf, profile)
  assert.ok(plan.report.overlapsDropped + plan.report.overlapsClipped >= 1)
  const { out } = applyEdits(buf, plan.edits)
  assert.equal(out.length, buf.length)
})

test('подсчёт: countOccurrences сдвигается на 1 байт (учитывает пересечения)', () => {
  assert.equal(countOccurrences(Buffer.from('aaaa'), 'aa'), 3)
})
