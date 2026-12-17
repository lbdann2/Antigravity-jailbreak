// badge: проверка / мгновенная отправка бейджа. push идёт через CDP, используется только для «увидеть прямо сейчас», оригинал остаётся в asar
import { EXIT } from '../util/args.mjs'
import { log } from '../util/log.mjs'
import { BADGE_JS, badgeJsFor, MARK } from '../layers/badge.mjs'
import { openAsar, readEntry } from '../host/asar/read.mjs'
import { existsSync } from 'node:fs'

const CDP = (cfg) => cfg.badge?.cdp || 9222

async function pages() {
  try {
    const list = await (await fetch(`http://127.0.0.1:${CDP({})}/json`)).json()
    // С версии 2.41.1 страница использует http://127.0.0.1:<port>, в 2.39 и ранее — https; оба варианта считаются страницами хоста
    return list.filter((t) => t.type === 'page' && /^https?:\/\/127\.0\.0\.1/.test(String(t.url)))
  } catch { return null }
}

function evaluate(target, expression) {
  return new Promise((resolve) => {
    const ws = new WebSocket(target.webSocketDebuggerUrl)
    const done = (v) => { try { ws.close() } catch {} ; resolve(v) }
    ws.onopen = () => ws.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression, returnByValue: true, awaitPromise: true } }))
    ws.onmessage = (m) => { const j = JSON.parse(m.data); if (j.id === 1) done(j.result?.result?.value) }
    setTimeout(() => done('timeout'), 6000)
  })
}

export async function run(cfg, { flags, opts, rest }) {
  const sub = rest[0] || 'status'
  const inAsar = existsSync(cfg.asarPath)
    ? (readEntry(openAsar(cfg.asarPath), '/dist/main.js')?.toString('utf8') || '').includes(MARK)
    : false

  if (sub === 'status') {
    const ps = await pages()
    const out = { inAsar, cdp: ps ? CDP(cfg) : null, pages: [] }
    for (const p of ps || []) {
      out.pages.push({ url: p.url, found: await evaluate(p, `!!document.getElementById('agarmor-badge')`) })
    }
    if (flags.json) { console.log(JSON.stringify(out, null, 2)); return EXIT.OK }
    log.raw('Установлено в asar: ' + (inAsar ? 'да' : 'нет'))
    if (!ps) log.raw('CDP не открыт (для живой проверки используйте app restart --cdp=9222)')
    for (const p of out.pages) log.raw(`  ${p.found ? 'есть' : 'нет'}  ${p.url.slice(0, 60)}`)
    return EXIT.OK
  }

  if (sub === 'push') {
    const ps = await pages()
    if (!ps) { log.error('CDP не открыт: сначала выполните app restart --cdp=9222'); return EXIT.ACTION }
    if (!ps.length) { log.warn('Нет страниц для инъекции'); return EXIT.ACTION }
    for (const p of ps) {
      await evaluate(p, badgeJsFor(cfg))
      const ok = await evaluate(p, `!!document.getElementById('agarmor-badge')`)
      log[ok ? 'ok' : 'warn'](`${ok ? 'Внедрено' : 'Не найдено после инъекции'}  ${p.url.slice(0, 60)}`)
    }
    return EXIT.OK
  }

  if (sub === 'check') {
    const ps = await pages()
    const out = { inAsar, cdp: ps ? CDP(cfg) : null, pages: [], pass: false }
    for (const p of ps || []) {
      const raw = await evaluate(p, `(async () => {
        const d0 = document.getElementById('agarmor-badge')
        if (!d0) return JSON.stringify({ has: false })
        await new Promise((r) => setTimeout(r, 700)) // Ждём завершения анимации появления, чтобы transform не искажал проверку попадания
        const d = document.getElementById('agarmor-badge')
        if (!d) return JSON.stringify({ has: false, vanished: true })
        // Когда окно свёрнуто/перекрыто, процесс рендеринга hidden: rAF и таймлайн анимаций заморожены на 0,
        // анимация появления застревает на opacity:0, и замер видимости даст ложноотрицательный результат. Сначала принудительно завершаем анимации.
        try { for (const a of d.getAnimations()) a.finish() } catch {}
        const r = d.getBoundingClientRect(), cs = getComputedStyle(d)
        const inside = r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight
        const at = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)
        return JSON.stringify({ has: true, rect: [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)],
                 inside, covered: at !== d && !d.contains(at),
                 visible: cs.visibility === 'visible' && (Number(cs.opacity) > 0.3 || document.visibilityState === 'hidden'),
                 hiddenPage: document.visibilityState === 'hidden', text: d.textContent })
      })()`)
      let parsed = {}
      try { parsed = JSON.parse(raw) } catch { parsed = { err: String(raw) } }
      out.pages.push({ url: p.url, ...parsed })
    }
    out.pass = Boolean(inAsar) && out.pages.length > 0 &&
      out.pages.every((p) => p.has && p.inside && !p.covered && p.visible && String(p.text || '').trim() === 'Бесконечное N-е поколение')
    if (flags.json) { console.log(JSON.stringify(out, null, 2)); return out.pass ? EXIT.OK : EXIT.ACTION }
    log.raw('Установлено в asar: ' + (inAsar ? 'да' : 'нет'))
    for (const p of out.pages) {
      const state = p.has ? (p.inside && !p.covered && p.visible ? 'видим' : `ошибка inside=${p.inside} covered=${p.covered} visible=${p.visible}`) : 'отсутствует'
      log.raw(`  ${state}  ${p.url.slice(0, 60)}${p.rect ? '  rect=' + p.rect.join(',') : ''}`)
    }
    log.raw(out.pass ? 'Самопроверка бейджа PASS' : 'Самопроверка бейджа FAIL')
    return out.pass ? EXIT.OK : EXIT.ACTION
  }

  log.error('badge <status|push|check>')
  return EXIT.FATAL
}
