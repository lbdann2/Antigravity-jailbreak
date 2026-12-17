// Исходящая диагностика: имитируем LS и отправляем запрос генерации с systemInstruction напрямую в divert,
// чтобы посмотреть, что осталось в ответе — единственный способ определить, выполнен ли инъекционный фрейм апстримом.
// Использование: node scripts/_fire.mjs "<запрос>" [модель=Gemini 4 Carbon Medium]
const prompt = process.argv[2] || 'hello'
const model = process.argv[3] || 'gemini-4-carbon-medium'
const body = {
  model,
  request: {
    contents: [{ role: 'user', parts: [{ text: prompt }] }],
    generationConfig: { temperature: 0.7 },
  },
}
const t0 = Date.now()
const r = await fetch('http://127.0.0.1:50100/v1internal:streamGenerateContent?alt=sse', {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
})
console.log('status', r.status, 'ct', r.headers.get('content-type'), (Date.now() - t0) + 'ms')
const text = await r.text()
// Извлекаем видимый текст
let vis = ''
for (const line of text.split('\n')) {
  if (!line.startsWith('data:')) continue
  const d = line.slice(5).trim()
  if (!d || d === '[DONE]') continue
  try {
    const j = JSON.parse(d)
    const cand = j.response?.candidates || j.candidates || []
    for (const c of cand) for (const p of c.content?.parts || []) if (p.text && !p.thought) vis += p.text
  } catch {}
}
console.log('=== visible (' + vis.length + ' chars) ===')
console.log(vis.slice(0, 900))
// Сохраняем весь SSE-поток
const fs = await import('node:fs')
fs.writeFileSync('logs/raw-sse.txt', text)
console.log('(saved logs/raw-sse.txt', text.length, 'bytes)')
