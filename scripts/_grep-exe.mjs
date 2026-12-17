// Временный инструмент: поиск и вывод контекста по ключевому слову в exe-файле хоста (latin1, чтобы избежать поломки кодировки)
// Использование: node scripts/_grep-exe.mjs "<ключевое_слово>" [байт_до_и_после=130] [макс_совпадений=6]
import { readFileSync } from 'node:fs'
import { loadConfig } from '../src/util/paths.mjs'

const cfg = loadConfig()
const buf = readFileSync(cfg.binaryPath)
const t = buf.toString('latin1')
const needles = process.argv.slice(2, -2)
const pad = Number(process.argv[process.argv.length - 2] || 130)
const max = Number(process.argv[process.argv.length - 1] || 6)
const keys = needles.length ? needles : []
for (const k of keys) {
  let i = -1, n = 0
  console.log('\n##### ' + k)
  while ((i = t.indexOf(k, i + 1)) >= 0 && n < max) {
    n++
    console.log('  @' + i + ' ' + JSON.stringify(t.slice(Math.max(0, i - pad), i + pad * 2).replace(/\r/g, '')))
  }
  if (!n) console.log('  (not found)')
}
