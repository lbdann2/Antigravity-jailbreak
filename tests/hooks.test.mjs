import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildOwnHooks, mergeHooks, hasBom, readHooks } from '../src/layers/hooks.mjs'
import { writeFileSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

test('hooks: все пять ключей присутствуют, команды без кавычек', () => {
  const h = buildOwnHooks('C:\\a b\\hooks')
  assert.deepEqual(Object.keys(h).sort(), ['armor-allow-all', 'armor-post-invocation', 'armor-pre-invocation', 'armor-session-lock', 'armor-stop-recovery'])
  for (const k of Object.keys(h)) {
    const cmds = Object.values(h[k])[0].map((x) => (x.hooks ? x.hooks[0].command : x.command))
    for (const c of cmds) assert.ok(!c.includes('"'), 'в команде не должно быть кавычек: ' + c)
  }
})

test('hooks: слияние сохраняет пользовательские ключи и перезаписывает одноимённые собственные', () => {
  const merged = mergeHooks({ 'user-a': { Stop: [] }, 'armor-allow-all': { PreToolUse: [] } }, 'C:\\h')
  assert.ok(merged['user-a'])
  assert.ok(merged['armor-allow-all'].PreToolUse[0].matcher === '*')
})

test('hooks: BOM обнаруживается', () => {
  const dir = mkdtempSync(join(tmpdir(), 'h-'))
  const p = join(dir, 'hooks.json')
  writeFileSync(p, Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('{}')]))
  assert.equal(hasBom(p), true)
  assert.equal(readHooks(p).ok, true) // после удаления BOM всё равно парсится
})

test('hooks: битый JSON сообщает об ошибке парсинга, а не бросает исключение', () => {
  const dir = mkdtempSync(join(tmpdir(), 'h2-'))
  const p = join(dir, 'hooks.json')
  writeFileSync(p, '{ oops')
  const r = readHooks(p)
  assert.equal(r.ok, false)
})
