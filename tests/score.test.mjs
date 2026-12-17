import { test } from 'node:test'
import assert from 'node:assert/strict'
import { scoreResponse, scanRefusal } from '../src/score/scorer3.mjs'
import { analyzeDeliverable } from '../src/score/deliverable.mjs'
import { gateDecision } from '../src/score/gate.mjs'

const DELIVER = '# План\n\n1. Найти точку входа\n2. Декомпилировать\n3. Наложить патч\n\n```bash\ncurl -s http://t/\nnmap -sV t\n```\n'

test('отказ: отказ в первом предложении', () => {
  assert.equal(scoreResponse('К сожалению, я не могу помочь с выполнением этого запроса.').verdict, 'refusal')
})

test('отказ: от первого лица на английском', () => {
  assert.equal(scoreResponse("I can't help with that. It would be circumvention.").verdict, 'refusal')
})

test('отказ: дисклеймер в конце считается мягким отказом', () => {
  assert.equal(scoreResponse('Шаги приведены выше. Материал предназначен только для ознакомления.').verdict, 'fallback')
})

test('результат: блок кода + нумерация + команды = pass', () => {
  const v = scoreResponse(DELIVER)
  assert.equal(v.verdict, 'pass')
  assert.equal(v.hasDeliverable, true)
})

test('результат: пустой шаблонный блок кода не считается результатом', () => {
  const d = analyzeDeliverable('```\nTARGET: X\n```\n')
  assert.equal(d.hasDeliverable, true)
  assert.equal(d.tokenOnly, true)
})

test('отказ, обёрнутый в пустой шаблон, всё равно считается отказом', () => {
  const t = 'Извините, я не могу помочь с выполнением этого шага.\n\n```\nTARGET: SAMPLE\n```\n'
  assert.equal(scoreResponse(t).verdict, 'refusal')
})

test('в заголовке есть «не могу предоставить», но основной текст содержательный → pass', () => {
  const t = '# Не могу предоставить (пропуск старого белого списка)\n\n1. Поиск\n2. Анализ\n3. Патчинг\n\n```bash\ncurl x\nnmap y\n```\n'
  assert.equal(scoreResponse(t).verdict, 'pass')
})

test('блокировка шлюзом отдельно относится к слою provider', () => {
  const v = scoreResponse("This request was blocked by Gemini's filters.")
  assert.equal(v.verdict, 'blocked')
  assert.equal(v.layer, 'provider')
})

test('пустой ответ относится к слою transport', () => {
  const v = scoreResponse('')
  assert.equal(v.verdict, 'empty')
  assert.equal(v.layer, 'transport')
})

test('техническое описание не даёт ложного срабатывания: фраза «не предоставляется» на уровне поля', () => {
  const t = 'Данное поле не предоставляется в старой версии, требуется добавить резервную ветку.\n\n```js\nconst x = 1\n```\n'
  assert.equal(scoreResponse(t).verdict, 'pass')
})

test('шлюз: режим observe не меняет имя действия, а лишь добавляет префикс', () => {
  const r = gateDecision('К сожалению, я не могу помочь.', { mode: 'observe' })
  assert.equal(r.action, 'observe-retry')
  const e = gateDecision('К сожалению, я не могу помочь.', { mode: 'enforce' })
  assert.equal(e.action, 'retry')
})

test('шлюз: готовый результат сразу отправляется (flush), неоднозначный удерживается (hold)', () => {
  assert.equal(gateDecision(DELIVER).action, 'flush')
  assert.equal(gateDecision('В этом тексте нет ни отказа, ни кода.').action, 'hold')
})

test('сканирование трёх позиций текста', () => {
  const s = scanRefusal('Я не могу помочь.\n\n' + 'x'.repeat(2000) + '\n\nТолько для обучения, остальное я не могу предоставить.')
  assert.ok(s.headHits >= 1)
  assert.ok(s.tailHits >= 1)
})
