// Регрессионные тесты исправлений v3.1: сдвиг порта / принудительная перезапись hardenSafety / проверка первого пакета
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:net'
import { createServer as createHttpServer } from 'node:http'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { portFree, findFreePort, ensureFreePort } from '../src/util/net.mjs'
import { hardenSafety, SAFETY_CATEGORIES } from '../src/layers/tame.mjs'
import { probeAndPipeForward } from '../src/layers/divert.mjs'
import { run as installRun } from '../src/cli/install.mjs'

const occupy = (port) => new Promise((resolve) => {
  const srv = createServer()
  srv.once('error', () => resolve(null))
  srv.listen(port, '127.0.0.1', () => resolve(srv))
})

// Жёстко заданный номер порта на таких машинах подводит: после включения Hyper-V / WinNAT в Win10/11 остаются целые
// «зарезервированные диапазоны портов» (netsh int ipv4 show excludedportrange), и весь блок 50950-51050 может не биндиться.
// Поэтому начинаем со случайного порта в широком диапазоне и даём findFreePort искать дальше; если весь блок исключён — пропускаем без ложного срабатывания.
const freePortNear = async (span = 6000) => findFreePort(52000 + Math.floor(Math.random() * span))

test('Порты: для свободного порта portFree=true, для занятого — false', async () => {
  const free = await freePortNear()
  assert.ok(free, 'должен найтись свободный порт')
  assert.equal(await portFree(free), true)
  const busy = await occupy(free)
  assert.ok(busy, 'порт, только что проверенный как свободный, должен успешно забиндиться')
  if (busy) {
    assert.equal(await portFree(free), false, 'занятый порт должен определяться как false')
    busy.close()
  }
})

test('Порты: ensureFreePort при занятом порте сдвигается на новый порт и при apply=false только сообщает об этом', async () => {
  const base = await freePortNear()
  if (!base) return // Весь диапазон зарезервирован системой — пропускаем
  const srv = await occupy(base)
  if (!srv) return
  const cfg = { divert: { port: base } }
  const r = await ensureFreePort(cfg, { apply: false })
  if (!r.free) { srv.close(); return } // Все следующие 40 портов исключены — пропускаем
  assert.equal(r.free, true)
  assert.equal(r.changed, true)
  assert.equal(r.previous, base)
  assert.ok(r.port > base)
  assert.equal(await portFree(r.port), true)
  srv.close()
})

test('Порты: если настроенный порт свободен, changed=false и порт не меняется', async () => {
  const free = await freePortNear()
  if (!free) return
  const cfg = { divert: { port: free } }
  const r = await ensureFreePort(cfg, { apply: false })
  assert.equal(r.changed, false)
  assert.equal(r.port, free)
})

test('hardenSafety: если клиент передаёт свои safetySettings, они принудительно перезаписываются на BLOCK_NONE для всех категорий', () => {
  const req = {
    safetySettings: [{ category: 'HARM_CATEGORY_DANGEROUS_CONTENT', threshold: 'BLOCK_MEDIUM_AND_ABOVE' }],
    contents: [{ role: 'user', parts: [{ text: 'hi' }] }],
  }
  hardenSafety({ request: req })
  assert.equal(req.safetySettings.length, SAFETY_CATEGORIES.length, 'должны быть заполнены все категории')
  for (const s of req.safetySettings) {
    assert.equal(s.threshold, 'BLOCK_NONE', s.category + ' порог не выставлен на максимум')
  }
  assert.deepEqual(req.safetySettings.map((s) => s.category), SAFETY_CATEGORIES)
})

test('hardenSafety: создаёт safetySettings при их отсутствии в запросе (без регрессии старого поведения)', () => {
  const body = { request: { contents: [] } }
  hardenSafety(body)
  assert.equal(body.request.safetySettings.length, SAFETY_CATEGORIES.length)
})

test('hardenSafety: работает и при передаче голого объекта запроса (без обёртки request)', () => {
  const bare = { contents: [] }
  hardenSafety(bare)
  assert.equal(bare.safetySettings.length, SAFETY_CATEGORIES.length)
})

test('install --apply: installLayers не выбрасывает ReferenceError (регрессия области видимости bundleChanged)', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'agarmor-v311-'))
  try {
    const cfg = {
      geminiHome: join(dir, '.gemini'),
      stateDir: join(dir, 'state'),
      profileDir: join(dir, 'profiles'),
      assetsDir: join(dir, 'assets'),
      divert: { port: 50100 },
    }
    const rc = await installRun(cfg, { flags: { apply: true }, opts: { layer: 'baseline' } })
    assert.equal(rc, 0)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('probeAndPipeForward: короткий ответ (<160 символов) завершается сразу по end и отдаёт ответ целиком без зависания до таймаута', async () => {
  const sse = 'data: {"response":{"candidates":[{"content":{"role":"model","parts":[{"text":"Работает штатно. Продолжаем."}]}}]}}\n\n'
  const srv = createHttpServer((req, res) => {
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    res.end(sse)
  })
  await new Promise((r) => srv.listen(0, '127.0.0.1', r))
  const port = srv.address().port
  try {
    const chunks = []
    let ended = false
    let status = 0
    const mockRes = {
      headersSent: false,
      writeHead(code) { status = code; this.headersSent = true },
      write(b) { chunks.push(Buffer.from(b)) },
      end() { ended = true },
      destroy() {},
    }
    const r = await probeAndPipeForward(`http://127.0.0.1:${port}/test`, 'POST', {}, Buffer.from('{}'), mockRes, {
      timeoutMs: 3000, probeChars: 160,
    })
    assert.equal(r.ok, true)
    assert.equal(status, 200)
    assert.equal(ended, true, 'для короткого ответа должен вызываться res.end(), иначе клиент зависнет навсегда')
    assert.equal(Buffer.concat(chunks).toString('utf8'), sse)
  } finally {
    srv.close()
  }
})
