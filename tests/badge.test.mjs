import { test } from 'node:test'
import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { openAsar } from '../src/host/asar/read.mjs'
import { injectBadge, MARK, BADGE_JS, badgeJs, logoSrc, TARGET_ENTRY } from '../src/layers/badge.mjs'
import { badgeBlock, HUB_RE } from '../src/layers/badge.mjs'
import { buildAsar } from './_helpers.mjs'

const asarWith = (main) => {
  const p = join(tmpdir(), 'badge-' + Date.now() + '-' + Math.random().toString(36).slice(2) + '.asar')
  writeFileSync(p, buildAsar({ packed: { [TARGET_ENTRY]: Buffer.from(main) } }))
  return openAsar(p)
}

test('бейдж: после инъекции содержит метку и внедряется только один раз', () => {
  const r1 = injectBadge(asarWith('console.log("main")\n'))
  assert.equal(r1.changed, true)
  const text = r1.override.toString('utf8')
  assert.ok(text.includes(MARK))
  assert.ok(text.includes('web-contents-created'))
  assert.ok(text.includes('Бесконечное N-е поколение'))
  assert.equal(injectBadge(asarWith(text)).changed, false)
})

test('бейдж: явно завершается ошибкой при отсутствии main.js', () => {
  const p = join(tmpdir(), 'badge2-' + Date.now() + '.asar')
  writeFileSync(p, buildAsar({ packed: { '/x.js': Buffer.from('1') } }))
  const r = injectBadge(openAsar(p))
  assert.equal(r.ok, false)
  assert.equal(r.why, 'main-missing')
})

test('стиль бейджа: белый фон + зелёный текст, единая палитра, без неона', () => {
  const js = badgeJs('')
  assert.match(js, /background:#ffffff/)
  assert.match(js, /color:#12b76a/)
  assert.match(js, /ag-dot/)
  assert.doesNotMatch(js, /#39FF14/)
})

test('клик по бейджу: переход на форум OpenOrigin', () => {
  const js = badgeJs('')
  assert.match(js, /window\.open\("https:\/\/openorigin\.link\/"/)
})

test('фоновый водяной знак отключён по умолчанию: только бейдж, без прозрачного фона и изображения водяного знака', () => {
  const js = badgeJs('data:image/webp;base64,AAAA')
  assert.match(js, /const WM = false/)
  assert.doesNotMatch(js, /background:transparent!important/)
  assert.doesNotMatch(js, /data:image\/webp;base64,AAAA/)
  assert.match(BADGE_JS, /const WM = false/)
})

test('фоновый водяной знак (при явном включении): используется logo, по центру окна, не перехватывает клики, рендерится в исходном размере', () => {
  const js = badgeJs('data:image/webp;base64,AAAA', { watermark: true })
  assert.match(js, /const WM = true/)
  assert.match(js, /agarmor-watermark/)
  assert.match(js, /img\.src = LOGO/)
  assert.match(js, /pointer-events:none/)
  assert.match(js, /max-width:100%/)
  assert.doesNotMatch(js, /width:100%;height:auto;max-height:100%/, 'нельзя растягивать, иначе будет размытие')
})

test('изображение водяного знака: ресурс base64 существует и читается', () => {
  const src = logoSrc()
  assert.ok(src.startsWith('data:image/webp;base64,'), 'должен читаться base64 логотипа')
  assert.ok(src.length > 10000, 'логотип слишком маленький, возможно, он не был упакован')
})

test('обратная совместимость экспорта: BADGE_JS по-прежнему является строкой', () => {
  assert.equal(typeof BADGE_JS, 'string')
  assert.ok(BADGE_JS.includes('agarmor-badge'))
})

// Начиная с 2.41.1 страница рендер-процесса перешла на http://127.0.0.1:<port> (в 2.39 и ранее был https).
// Если разрешать только https, хук инъекции пропустит все страницы как внешние, и бейдж пропадёт из интерфейса.
test('определение страницы хоста: учитываются loopback-страницы http и https, внешние сайты — нет', () => {
  const re = new RegExp(HUB_RE)
  assert.ok(re.test('http://127.0.0.1:52053/#t=abc'), 'http-страница версии 2.41.1 должна пропускаться')
  assert.ok(re.test('https://127.0.0.1:59291/c/067b7abe'), 'https-страница версии 2.39 по-прежнему должна пропускаться')
  assert.ok(!re.test('https://example.com/'), 'внешние страницы не должны получать инъекцию')
})

test('внедрённый код хука использует регулярное выражение, разрешающее и http, и https', () => {
  const block = badgeBlock({ watermark: false })
  assert.match(block, /\/\^https\?:\\\/\\\/127\\\.0\\\.0\\\.1\//)
})
