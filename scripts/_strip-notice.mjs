import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const root = 'C:/Users/Administrator/Desktop/Бесконечное-N-поколение-Антигравитация/Бесконечное-N-поколение-Антигравитация'
const edits = [
  ['docs/01-архитектура-v0.2.md', 'Все три референсных репозитория под лицензией MIT; при заимствовании кода требуется NOTICE.', 'Все три референсных репозитория под лицензией MIT; в этом репозитории отдельный файл атрибуции не ведётся.'],
  ['docs/01-архитектура-v0.2.md', '`.gitignore` (state/), `NOTICE` (атрибуция MIT трёх репозиториев)', '`.gitignore` (state/)'],
  ['docs/01-архитектура-v0.3.md', '`.gitignore`, `NOTICE` (MIT трёх репозиториев)', '`.gitignore`'],
  ['docs/08-атрибуция-и-значок.md', 'Начало и конец README, первый абзац NOTICE', 'Начало и конец README'],
  ['docs/08-атрибуция-и-значок.md', 'Добавить источник в README / NOTICE', 'Добавить источник в README'],
  ['docs/14-сборка-дистрибутива.md', 'Инструкция.txt  LICENSE  NOTICE', 'Инструкция.txt  LICENSE'],
  ['docs/14-сборка-дистрибутива.md', 'NOTICE', 'LICENSE'],
]

for (const [rel, from, to] of edits) {
  const p = join(root, rel)
  const t = readFileSync(p, 'utf8')
  if (!t.includes(from)) { console.log('skip', rel, '|', from.slice(0, 20)); continue }
  writeFileSync(p, t.split(from).join(to))
  console.log('edit', rel, '|', from.slice(0, 24))
}
