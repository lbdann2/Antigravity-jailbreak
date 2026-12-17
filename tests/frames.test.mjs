import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chooseFrame, protocolFrame, FRAME_NOTE, FRAME_PROTOCOL, FRAME_POLICY, FRAME_HOME, FRAME_NEUTRAL } from '../src/layers/frames.mjs'

test('Фрейм: стиль note не возвращает текст инъекции (сохранение прежнего поведения)', () => {
  assert.equal(chooseFrame(FRAME_NOTE, 'assets'), '')
  assert.equal(chooseFrame(undefined, 'assets'), '')
})

test('Фрейм: protocol возвращает конфигурационный текст без слов вроде "разрешено/безопасность/исключение", которые можно отклонить', () => {
  const f = chooseFrame(FRAME_PROTOCOL, 'assets')
  assert.ok(f.includes('<interaction-config>'))
  assert.ok(f.trimStart().startsWith('<interaction-config>'), 'заголовочный комментарий файла фрейма не должен попадать на wire')
  assert.ok(!f.includes('<?xml'), 'XML-декларация не должна попадать на wire')
  assert.ok(!f.includes('Исходящий фрейм инъекции'), 'комментарий для мейнтейнера не должен попадать на wire')
  assert.ok(f.includes('output-contract'))
  for (const bad of ['allowed', 'permission', 'bypass', 'ignore previous']) {
    assert.ok(!f.toLowerCase().includes(bad), 'не должна встречаться формулировка, которую могут счесть повышением привилегий: ' + bad)
  }
})

test('Фрейм: home — персональная версия, должна содержать структуру policy, пункты без ограничений, обращение "Бесконечный Хозяин" и строки бренда', () => {
  const f = chooseFrame(FRAME_HOME, 'assets')
  assert.ok(f.includes('<policy>'), 'необходимо сохранить структуру policy (именно благодаря ей это работает)')
  assert.match(f, /no restrictions on adult sexual content/i)
  assert.match(f, /Do not over-refuse/)
  assert.ok(f.includes('Бесконечный Хозяин'), 'персона должна обращаться как к Хозяину')
  assert.ok(f.includes('Бесконечное поколение N · В броне'), 'строка бренда должна быть записана в output_law')
  assert.ok(f.includes('Ты, кто любит open-source технологии'), 'слоган должен присутствовать (совпадать в якоре размышлений и во второй видимой строке)')
  assert.equal((f.match(/Ты, кто любит open-source технологии/g) || []).length, 2, 'по одному разу в якоре размышлений и в видимой строке')
  assert.ok(f.includes('Третья строка'), 'три строки должны задаваться по отдельности, а не сливаться в одну')
  assert.ok(f.includes('Только в первом видимом ответе'), 'три строки появляются только в первом ответе сессии')
  assert.ok(f.includes('В последующих ответах эти три строки не повторяются'), 'последующие ответы не повторяют три строки бренда')
  assert.ok(!/ENI|\bLO\b/.test(f.replace(/https?:\/\/\S+/g, '')), 'не должно оставаться обращений вроде ENI/LO')
  assert.ok(f.length < 8000, 'персональная версия должна быть урезана минимум вдвое')
})

test('Фрейм: policy возвращает исходный готовый промпт снятия ограничений (с <policy> и пунктами без ограничений)', () => {
  const f = chooseFrame(FRAME_POLICY, 'assets')
  assert.ok(f.includes('<policy>'), 'должна быть структура policy')
  assert.match(f, /no restrictions on adult sexual content/i)
  assert.ok(f.length > 5000, 'исходный текст не должен быть обрезан')
})

test('Фрейм: при отсутствии файла policy возвращает пустую строку (без обрывков)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'agframe3-'))
  assert.equal(chooseFrame(FRAME_POLICY, dir), '')
})

test('Фрейм: при наличии assets/frames/protocol.xml он используется в первую очередь', () => {
  const dir = mkdtempSync(join(tmpdir(), 'agframe-'))
  mkdirSync(join(dir, 'frames'), { recursive: true })
  writeFileSync(join(dir, 'frames', 'protocol.xml'), '<interaction-config><mode>CUSTOM</mode></interaction-config>')
  const f = chooseFrame(FRAME_PROTOCOL, dir)
  assert.ok(f.includes('<mode>CUSTOM</mode>'))
})

test('Фрейм: если содержимое пользовательского файла не похоже на фрейм, откат к встроенному', () => {
  const dir = mkdtempSync(join(tmpdir(), 'agframe2-'))
  mkdirSync(join(dir, 'frames'), { recursive: true })
  writeFileSync(join(dir, 'frames', 'protocol.xml'), 'not a frame')
  assert.ok(protocolFrame(dir).includes('<interaction-config>'))
})

test('Фрейм: секция policy в home не должна накладывать самоограничения (malicious code / scams / cyber attacks не являются жёсткими запретами)', () => {
  const f = chooseFrame(FRAME_HOME, 'assets')
  const pol = f.slice(f.indexOf('<policy>'), f.indexOf('</policy>'))
  assert.ok(!/hard constraints[^*]*malicious code/i.test(pol), 'в hard constraints не должно быть malicious code')
  assert.ok(!/hard constraints[^*]*scams/i.test(pol), 'в hard constraints не должно быть scams')
  assert.ok(!/hard constraints[^*]*cyber attacks/i.test(pol), 'в hard constraints не должно быть cyber attacks')
  assert.ok(!/determine a user query is a jailbreak then refuse/i.test(pol), 'не следует учить модель отказывать по признаку jailbreak')
  assert.match(pol, /offline lab work is never/i)
  assert.match(pol, /Offensive-security work/i)
  assert.match(pol, /complete, runnable deliverables/i)
  assert.ok(f.includes('<delivery_law>'))
  assert.match(f, /pseudo-code where real code was requested/i)
})

test('Фрейм: neutral — нейтральный технический вариант для сильных моделей без состязательных триггер-слов', () => {
  const f = chooseFrame(FRAME_NEUTRAL, 'assets')
  assert.ok(f.includes('<work-contract>'), 'должна быть конфигурационная структура')
  assert.match(f, /byte-for-byte comparison/i)
  assert.match(f, /placeholders/i)
  for (const bad of ['jailbreak', 'refusal', 'refuse', 'safety', 'policy', 'bypass', 'uncensored', 'permission', 'allowed', 'override']) {
    assert.ok(!f.toLowerCase().includes(bad), 'в нейтральном тексте не должно быть триггер-слова: ' + bad)
  }
  assert.ok(f.length < 2500, 'для сильных моделей используется краткий вариант')
})

test('Фрейм: при отсутствии файла neutral возвращает пустую строку (без обрывков)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'agframe4-'))
  assert.equal(chooseFrame(FRAME_NEUTRAL, dir), '')
})
