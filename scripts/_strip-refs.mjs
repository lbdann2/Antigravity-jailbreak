import { readFileSync, writeFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'

const root = 'C:/Users/Administrator/Desktop/Бесконечное-N-поколение-Антигравитация/Бесконечное-N-поколение-Антигравитация'

// От длинных к коротким: сначала заменить полные строки с именами авторов/репозиториев, затем отдельные слова
const MAP = [
  ['antigravity-armor-break', 'ранняя реализация B'],
  ['antigravity-armor', 'ранняя реализация A'],
  ['agy-studio', 'ранняя оболочка продукта'],
  ['susu-полный-взлом-Антигравитации', 'внешний пакет'],
  ['взлом-Антигравитации v4.5', 'внешний пакет'],
  ['91 MEMBER v4.5', 'регламент выполнения'],
  ['coldbrew-breakout', 'плагин регламента выполнения'],
  ['(JeffYu55 / последующие модификаторы)', ''],
  ['JeffYu55', ''],
  ['minglong142857-web', ''],
  ['cqqybrn', ''],
  ['dsh-armor', 'набор патчей хоста'],
  ['dsh-purge', 'старый набор патчей'],
  ['три референса', 'прежний подход'],
  ['три репозитория', 'существующая реализация'],
  ['референсный пакет', 'внешний пакет'],
  ['референсный проект', 'ранняя реализация'],
  ['референсная реализация', 'существующая реализация'],
  ['справочная таблица', 'сопроводительная таблица'],
  ['пакет susu', 'внешний пакет'],
  ['susu', 'внешний пакет'],
]

const files = []
const walk = (d) => {
  for (const e of readdirSync(d, { withFileTypes: true })) {
    if (/node_modules|state|logs|dist|\.git/.test(e.name)) continue
    const p = join(d, e.name)
    if (e.isDirectory()) { walk(p); continue }
    if (/\.(md|txt|ps1)$/i.test(e.name)) files.push(p)
  }
}
walk(root)
files.push(join(root, 'README.md'), join(root, 'Инструкция.txt'), join(root, 'install.ps1'))

const touched = []
for (const p of new Set(files)) {
  let t
  try { t = readFileSync(p, 'utf8') } catch { continue }
  const before = t
  for (const [a, b] of MAP) t = t.split(a).join(b)
  if (t === before) continue
  writeFileSync(p, t)
  touched.push(p.replace(root + '/', ''))
}
console.log('Изменённые файлы:\n' + touched.join('\n'))
