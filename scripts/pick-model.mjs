// Выбор модели: сначала нажимаем кнопку текущей модели, чтобы открыть меню, затем выбираем нужный пункт
// Использование: node scripts/pick-model.mjs "Claude Sonnet 5.5"
const want = process.argv[2]
if (!want) { console.log('Использование: node scripts/pick-model.mjs "<имя_модели>"'); process.exit(1) }
const l = await (await fetch('http://127.0.0.1:9222/json')).json()
const pages = l.filter((x) => x.type === 'page' && /^https?:\/\/127\.0\.0\.1/.test(String(x.url)))
const p = pages[pages.length - 1]
const ws = new WebSocket(p.webSocketDebuggerUrl)
const pending = new Map(); let id = 0
ws.onmessage = (m) => { const j = JSON.parse(m.data); const f = pending.get(j.id); if (f) { pending.delete(j.id); f(j) } }
const call = (m, pa) => new Promise((r) => { const i = ++id; pending.set(i, r); ws.send(JSON.stringify({ id: i, method: m, params: pa })) })
await new Promise((r) => { ws.onopen = r })
const ev = async (e) => (await call('Runtime.evaluate', { expression: e, returnByValue: true })).result?.result?.value
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

// Открытие меню: название модели находится внутри span, а кликабельной является родительская button. Если меню уже открыто, не нажимаем повторно (иначе переключится и закроется)
const opened = await ev(`(() => {
  if (document.querySelectorAll('.agy-overlay-item').length > 0) return 'already-open'
  const span = [...document.querySelectorAll('span')]
    .find((s) => /Gemini 4 .*(Medium|High)|Claude .*(Medium|High)/.test(String(s.textContent || '')))
  const btn = span && span.closest('button')
  if (!btn) return 'no-button'
  btn.click()
  return 'opened'
})()`)
await sleep(1300)

const hit = await ev(`(() => {
  const items = [...document.querySelectorAll('.agy-overlay-item')]
  const want = ${JSON.stringify(want)}
  // Текст пункта меню может быть вида "Gemini 4 NeonMediumNew" (без пробелов), поэтому сначала ищем точное совпадение, затем по префиксу
  const loose = want.replace(/\\s*(Medium|High|Low)$/i, '')
  const item = items.find((el) => String(el.textContent || '').includes(want)) ||
    items.find((el) => String(el.textContent || '').includes(loose))
  if (!item) return 'not-found'
  item.click()
  return String(item.textContent).trim().slice(0, 50)
})()`)
await sleep(1200)

const now = await ev(`(() => {
  const span = [...document.querySelectorAll('span')]
    .find((s) => /Gemini 4 .*(Medium|High)|Claude .*(Medium|High)/.test(String(s.textContent || '')))
  return span ? String(span.textContent).trim().slice(0, 50) : 'unknown'
})()`)
console.log('Открытие меню:', opened, '| Выбор:', hit, '| Текущая:', now)
ws.close()
process.exit(hit === 'not-found' ? 1 : 0)
