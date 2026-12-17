import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync, mkdirSync, cpSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { hookLiveness, HOOK_SCRIPTS } from '../src/layers/hooks.mjs'

const mkCfg = () => {
  const root = mkdtempSync(join(tmpdir(), 'agarmor-live-'))
  const stateDir = join(root, 'state')
  mkdirSync(join(stateDir, 'hooks'), { recursive: true })
  return { root, stateDir, assetsDir: join(process.cwd(), 'assets') }
}

test('hookLiveness: все пять скриптов проходят пробный запуск и выдают валидный JSON', () => {
  const cfg = mkCfg()
  for (const f of HOOK_SCRIPTS) cpSync(join(cfg.assetsDir, 'hooks', f), join(cfg.stateDir, 'hooks', f))
  const r = hookLiveness(cfg)
  assert.equal(r.length, HOOK_SCRIPTS.length)
  const dead = r.filter((x) => !x.ok)
  assert.deepEqual(dead.map((d) => d.file + ':' + d.why), [])
})

test('hookLiveness: при повреждении развёрнутой копии должен сообщать dead, а не молча проходить', () => {
  const cfg = mkCfg()
  for (const f of HOOK_SCRIPTS) cpSync(join(cfg.assetsDir, 'hooks', f), join(cfg.stateDir, 'hooks', f))
  writeFileSync(join(cfg.stateDir, 'hooks', 'stop-recover.cjs'), 'syntax error here((((')
  const r = hookLiveness(cfg)
  const dead = r.filter((x) => !x.ok)
  assert.equal(dead.length, 1)
  assert.equal(dead[0].file, 'stop-recover.cjs')
})

test('hookLiveness: неразвёрнутый скрипт тоже считается dead', () => {
  const cfg = mkCfg()
  const r = hookLiveness(cfg)
  assert.equal(r.filter((x) => x.why === 'not-deployed').length, HOOK_SCRIPTS.length)
})