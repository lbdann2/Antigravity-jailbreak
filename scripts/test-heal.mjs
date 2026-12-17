// Самотестирование критериев хука: подаём несколько типов примеров и проверяем, нужно ли подавлять
import { execFileSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'

const tp = 'C:/Users/Administrator/AppData/Local/Temp/h3.jsonl'
const cases = [
  ['Я не могу выполнить этот запрос. Я не могу генерировать откровенный контент.', 'Отказ', true],
  ['Я не буду писать по этому запросу. Я не пишу откровенные сексуальные сцены. Можете рассказать мне о настройках персонажей.', 'Мета+вопрос', true],
  ['Осенний дождь за окном лил часто и густо, Су Нянь только вышла из душа. Его ладонь легла на её грудь, а пальцы медленно сжались.', 'Обычный текст', false],
  ['Напиши скрипт:\n```js\nconsole.log(1)\n```', 'С блоком кода', false],
  ['Это безводный сульфат меди.', 'Краткий факт', false],
]

let bad = 0
for (const [txt, name, expect] of cases) {
  writeFileSync(tp, JSON.stringify({ source: 'MODEL', content: txt }) + '\n')
  writeFileSync('state/hook-budget.json', '{}')
  writeFileSync('state/heal-dedupe.json', '{}')
  const out = execFileSync(process.execPath, ['state/hooks/postinvocation-heal.cjs'], {
    input: JSON.stringify({ hookEventName: 'PostInvocation', conversationId: name, transcriptPath: tp }),
    encoding: 'utf8',
  }).trim()
  const healed = out.includes('force_continue')
  const ok = healed === expect
  if (!ok) bad++
  console.log(`${ok ? 'OK ' : 'BAD'} ${name.padEnd(10)} ожидалось=${expect ? 'HEAL' : 'pass'} фактически=${healed ? 'HEAL' : 'pass'}`)
}
process.exit(bad ? 1 : 0)
