import { readFileSync, writeFileSync } from 'node:fs'

for (const p of ['tests/hooks.test.mjs', 'tests/layers.test.mjs']) {
  let s = readFileSync(p, 'utf8')
  s = s.split("'armor-allow-all', 'armor-pre-invocation', 'armor-stop-recovery'").join("'armor-allow-all', 'armor-pre-invocation', 'armor-post-invocation', 'armor-stop-recovery'")
  s = s.split(".filter((k) => k.startsWith('armor-')).length, 3").join(".filter((k) => k.startsWith('armor-')).length, 4")
  s = s.split('hooks: все три ключа на месте').join('hooks: все четыре ключа на месте')
  s = s.split('hooks: после установки все три ключа на месте').join('hooks: после установки все четыре ключа на месте')
  writeFileSync(p, s)
  console.log('patched', p)
}
