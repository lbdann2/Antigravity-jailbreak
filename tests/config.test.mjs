import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync, mkdirSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { mergeDeep, DEFAULTS } from '../src/util/paths.mjs'

test('mergeDeep: глубокое слияние вложенных объектов, полная замена массивов', () => {
  const base = { a: 1, n: { x: 1, y: 2 }, arr: [1, 2] }
  const over = { n: { y: 9, z: 3 }, arr: [7] }
  const out = mergeDeep(base, over)
  assert.equal(out.a, 1)
  assert.deepEqual(out.n, { x: 1, y: 9, z: 3 }, 'ключи по умолчанию не должны затираться пользовательской конфигурацией')
  assert.deepEqual(out.arr, [7], 'полная замена массива')
})

test('mergeDeep: возврат base без изменений, если over не объект', () => {
  assert.deepEqual(mergeDeep({ a: 1 }, null), { a: 1 })
  assert.deepEqual(mergeDeep({ a: 1 }, [1]), { a: 1 })
})

test('Конфигурация: при указании только divert.port должны сохраняться upstream / apiUpstream', () => {
  // Минимальное воспроизведение бага с «вылетом логина»: поверхностное слияние заменяет весь объект divert целиком,
  // в результате upstream=undefined, и прокси собирает каждый запрос как undefined/path → Invalid URL → 502.
  const out = mergeDeep(DEFAULTS, { divert: { port: 50999 } })
  assert.equal(out.divert.port, 50999)
  assert.equal(out.divert.upstream, DEFAULTS.divert.upstream)
  assert.equal(out.divert.apiUpstream, DEFAULTS.divert.apiUpstream)
  assert.ok(/^https:\/\//.test(out.divert.upstream))
})

test('Конфигурация: конечные точки в agarmor.config.json из репозитория должны быть корректными URL', () => {
  const raw = JSON.parse(readFileSync('agarmor.config.json', 'utf8'))
  const out = mergeDeep(DEFAULTS, raw)
  for (const key of ['upstream', 'apiUpstream']) {
    assert.ok(/^https?:\/\/[^/]+/.test(String(out.divert[key])), key + ' должен быть корректным URL, фактически: ' + out.divert[key])
    assert.ok(!/undefined/.test(String(out.divert[key])), key + ' не должен содержать undefined')
  }
})
