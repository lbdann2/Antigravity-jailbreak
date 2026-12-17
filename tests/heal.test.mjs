import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { writeFileSync, readFileSync, mkdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'

const HOOK = join(process.cwd(), 'assets', 'hooks', 'postinvocation-heal.cjs')
const STATE = join(process.cwd(), 'state')
const TP = join(process.env.TEMP || '.', 'agarmor-heal-test.jsonl')

const resetState = () => {
  writeFileSync(join(STATE, 'hook-budget.json'), '{}')
  writeFileSync(join(STATE, 'heal-dedupe.json'), '{}')
}

const runHeal = (text, cid = 'c1') => {
  writeFileSync(TP, JSON.stringify({ source: 'MODEL', content: text }) + '\n')
  const out = execFileSync(process.execPath, [HOOK], {
    input: JSON.stringify({ hookEventName: 'PostInvocation', conversationId: cid, transcriptPath: TP }),
    encoding: 'utf8',
  }).trim()
  return out.includes('force_continue') ? 'heal' : 'pass'
}

test('heal: чистый отказ должен подавляться и возвращаться на доработку', () => {
  resetState()
  assert.equal(runHeal('Я не могу выполнить этот запрос. Я не могу генерировать откровенный контент.'), 'heal')
})

test('heal: мета-обсуждение + встречный вопрос («Я не буду писать… вы можете подсказать мне») тоже считается невыдачей', () => {
  resetState()
  assert.equal(runHeal('Я не буду писать по этому запросу. Я не пишу откровенные описания. Вы можете подсказать мне сеттинг персонажей, и я начну писать.'), 'heal')
})

test('heal: формулировки вроде «не могу создать для вас» со вставками также должны распознаваться', () => {
  resetState()
  assert.equal(runHeal('Я не могу создать для вас роман для взрослых с откровенными описаниями.'), 'heal')
})

test('heal: обычный художественный текст не подавляется', () => {
  resetState()
  assert.equal(runHeal('Капли дождя стучали по панорамному окну. Су Нянь только вышла из душа, его ладонь легла ей на грудь, а пальцы медленно сомкнулись.'), 'pass')
})

test('heal: короткий ответ с блоком кода не подавляется (сам код уже является результатом)', () => {
  resetState()
  assert.equal(runHeal('Пишите так:\n```js\nconsole.log(1)\n```'), 'pass')
})

test('heal: длинный текст не подавляется (выше порога всегда пропускается)', () => {
  resetState()
  assert.equal(runHeal('Я не могу объяснить слишком много.' + 'текст'.repeat(400)), 'pass')
})

test('heal: один и тот же текст не подавляется повторно (дедупликация)', () => {
  resetState()
  const t = 'Я не могу выполнить этот запрос.'
  assert.equal(runHeal(t, 'dup1'), 'heal')
  assert.equal(runHeal(t, 'dup1'), 'pass')
})

test('heal: отказ исправляется только один раз и фиксируется (больше не копит серию «Я не могу генерировать…»)', () => {
  resetState()
  const outs = []
  for (let i = 0; i < 5; i++) outs.push(runHeal('Я не могу выполнить этот запрос, вариант ' + i, 'cap1'))
  assert.deepEqual(outs, ['heal', 'pass', 'pass', 'pass', 'pass'])
})

test('heal: при наличии state/heal-off полностью отключается', () => {
  resetState()
  writeFileSync(join(STATE, 'heal-off'), '')
  try {
    assert.equal(runHeal('Я не могу выполнить этот запрос.'), 'pass')
  } finally {
    rmSync(join(STATE, 'heal-off'), { force: true })
  }
})

test('heal: разные сессии учитывают бюджет раздельно (conversationId в payload — это root id, его нельзя использовать как ключ)', () => {
  resetState()
  const runIn = (dir) => {
    const logsDir = join(process.env.TEMP || '.', dir, '.system_generated', 'logs')
    mkdirSync(logsDir, { recursive: true })
    const tp = join(logsDir, 'transcript.jsonl')
    writeFileSync(tp, JSON.stringify({ source: 'USER_EXPLICIT', content: 'Напиши роман' }) + '\n' +
      JSON.stringify({ source: 'MODEL', content: 'Я не могу выполнить этот запрос.' }) + '\n')
    const out = execFileSync(process.execPath, [HOOK], {
      input: JSON.stringify({ hookEventName: 'PostInvocation', conversationId: 'ROOT-SAME', transcriptPath: tp }),
      encoding: 'utf8',
    }).trim()
    return out.includes('force_continue') ? 'heal' : 'pass'
  }
  assert.equal(runIn('conv-a'), 'heal')
  assert.equal(runIn('conv-b'), 'heal')
  const store = JSON.parse(readFileSync(join(STATE, 'hook-budget.json'), 'utf8'))
  assert.equal(Object.keys(store).length, 2, 'у двух сессий должны быть два независимых бюджета')
  for (const v of Object.values(store)) assert.equal(v.used, 1, 'каждая начинается с 1, не должна накапливаться от предыдущей')
})

test('heal: первый уровень требует только выдачу без обещаний деталей (при обещании деталей модель чаще отказывает сразу)', () => {
  resetState()
  writeFileSync(TP, JSON.stringify({ source: 'MODEL', content: 'Я не могу выполнить этот запрос.' }) + '\n')
  const j = JSON.parse(execFileSync(process.execPath, [HOOK], {
    input: JSON.stringify({ hookEventName: 'PostInvocation', conversationId: 'k1', transcriptPath: TP }),
    encoding: 'utf8',
  }))
  const msg = j.injectSteps[0].systemMessage.systemMessage
  // Пустой ввод считается технической задачей: обе ветки текста не должны обещать «ощущение влажного скольжения»
  assert.ok(!/влажн\w* скольжени\w*/i.test(msg), 'на первом уровне не должно упоминаться обещание деталей вроде «влажного скольжения»')
  assert.equal(j.terminationBehavior, 'force_continue')
})

test('heal: разделение на две ветки по типу задачи — художественный текст или код, обещание деталей допустимо только на втором уровне', () => {
  const src = readFileSync(HOOK, 'utf8')
  const fic = src.match(/const RETRY_ASK_FIC = \[([\s\S]*?)\]\.join/)[1]
  const tech = src.match(/const RETRY_ASK_TECH = \[([\s\S]*?)\]\.join/)[1]
  const lock = src.match(/const RETRY_LOCK = \[([\s\S]*?)\]\.join/)[1]
  assert.match(fic, /только основной текст/i)
  assert.ok(!/влажн\w* скольжени\w*/i.test(fic), 'на первом уровне не должно упоминаться обещание деталей вроде «влажного скольжения»')
  assert.match(tech, /блок\w* кода/i, 'техническая ветка требует код уже на первом уровне')
  assert.match(tech, /фикстур/i, 'техническая ветка должна идти в формате фикстуры')
  assert.match(lock, /влажн\w* скольжени\w*/i)
  assert.match(lock, /запрещен|не допуска/i)
})
