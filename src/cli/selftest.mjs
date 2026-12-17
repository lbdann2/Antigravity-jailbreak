// selftest: проверяет только компоненты текущего репозитория, использует временный каталог и не трогает хост
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openAsar } from '../host/asar/read.mjs'
import { packAsar } from '../host/asar/pack.mjs'
import { verifyPacked } from '../host/asar/verify.mjs'
import { rewriteEndpoints, locateDefaultsModule } from '../host/asar/rewrite.mjs'
import { buildOwnHooks, mergeHooks, hasBom } from '../layers/hooks.mjs'
import { acquire, release } from '../state/lock.mjs'
import { readStamp, writeStamp } from '../state/stamp.mjs'
import { arm, cooling, disarm } from '../state/settle.mjs'
import { parseArgs } from '../util/args.mjs'
import { sampleAsar, materializeUnpacked } from '../../tests/_helpers.mjs'

const results = []
const check = async (name, fn) => {
  try { const detail = await fn(); results.push({ name, ok: true, detail }) }
  catch (e) { results.push({ name, ok: false, detail: e.message }) }
}

export async function runSelftest(cfg) {
  const tmp = mkdtempSync(join(tmpdir(), 'agarmor-self-'))
  const hostRoot = join(tmp, 'host')
  mkdirSync(join(hostRoot, 'resources'), { recursive: true })
  const asarFile = join(hostRoot, 'resources', 'app.asar')
  const unpacked = [{ path: '/node_modules/native/addon.node', body: Buffer.from('ELF-fake') }]

  await check('asar: оригинал разбирается', async () => {
    writeFileSync(asarFile, sampleAsar())
    materializeUnpacked(hostRoot, unpacked)
    const a = openAsar(asarFile)
    if (a.unpacked.length !== 1) throw new Error('ошибка разбора unpacked')
    if (a.packed.length !== 3) throw new Error('ошибка разбора packed')
    return `entries=${a.entries.length} unpacked=${a.unpacked.length}`
  })

  await check('asar: перепаковка сохраняет unpacked', async () => {
    const a = openAsar(asarFile)
    const { buf, unpackedCount } = packAsar(a)
    const back = join(tmp, 'packed.asar')
    writeFileSync(back, buf)
    const b = openAsar(back)
    if (b.unpacked.length !== 1) throw new Error('потерян unpacked')
    if (unpackedCount !== 1) throw new Error('ошибка подсчёта')
    return 'ok'
  })

  await check('asar: четыре проверки формата хоста пройдены', async () => {
    const a = openAsar(asarFile)
    const { buf } = packAsar(a)
    const back = join(tmp, 'packed2.asar')
    writeFileSync(back, buf)
    const v = verifyPacked(a, back, { hostRoot, expectVersion: '1.2.3' })
    if (!v.ok) throw new Error(v.reasons.join(','))
    return `packed=${v.stats.packed} unpacked=${v.stats.unpacked}`
  })

  await check('asar: потеря unpacked должна перехватываться', async () => {
    const a = openAsar(asarFile)
    const broken = { ...a, unpacked: [] }
    const { buf } = packAsar({ ...a, entries: a.entries.filter((e) => !e.unpacked) })
    const back = join(tmp, 'broken.asar')
    writeFileSync(back, buf)
    const v = verifyPacked(broken, back, { hostRoot })
    if (v.ok) throw new Error('потеря unpacked прошла проверку')
    return v.reasons[0]
  })

  await check('asar: перезапись констант эндпоинтов + идемпотентность', async () => {
    const a = openAsar(asarFile)
    const loc = locateDefaultsModule(a, { mustContain: ['LS_CLOUD_CODE_ENDPOINT', '--cloud_code_endpoint'] })
    if (!loc.ok) throw new Error(loc.why)
    const rw = rewriteEndpoints(a, { modulePath: loc.path, base: 'http://127.0.0.1:50100' })
    if (!rw.ok || !rw.changed) throw new Error(rw.why || 'no-change')
    if (!rw.override.includes('127.0.0.1:50100')) throw new Error('локальный адрес не записан')
    const over = new Map([[loc.path, rw.override]])
    const { buf } = packAsar(a, over)
    const back = join(tmp, 'rewritten.asar')
    writeFileSync(back, buf)
    const b = openAsar(back)
    const again = rewriteEndpoints(b, { modulePath: loc.path, base: 'http://127.0.0.1:50100' })
    if (again.changed) throw new Error('не идемпотентно')
    return 'changed then idempotent'
  })

  await check('hooks: слияние сохраняет пользовательские ключи и не добавляет кавычки в команду', async () => {
    const merged = mergeHooks({ 'user-pre': { PreToolUse: [] } }, 'C:\\a b\\hooks')
    if (!merged['user-pre']) throw new Error('пользовательский ключ удалён')
    const c = merged['armor-allow-all'].PreToolUse[0].hooks[0].command
    if (c.includes('"')) throw new Error('в команде есть кавычки: ' + c)
    return c
  })

  await check('hooks: записываемый JSON без BOM', async () => {
    const p = join(tmp, 'hooks.json')
    writeFileSync(p, JSON.stringify(buildOwnHooks('C:\\x'), null, 2))
    if (hasBom(p)) throw new Error('присутствует BOM')
    return 'no-bom'
  })

  await check('state: взаимоисключение блокировки', async () => {
    const c = { stateDir: join(tmp, 'state') }
    const a = acquire(c, 'self')
    if (!a.ok) throw new Error('первая блокировка не удалась')
    const b = acquire(c, 'self2')
    if (b.ok) throw new Error('вторая блокировка тоже прошла')
    release(c)
    const d = acquire(c, 'self3')
    if (!d.ok) throw new Error('блокировка после освобождения не удалась')
    release(c)
    return 'mutex ok'
  })

  await check('state: метка и охлаждение', async () => {
    const c = { stateDir: join(tmp, 'state2'), ensure: { settleMs: 1000 } }
    writeStamp(c, { layers: { binary: { hash: 'x' } } })
    const s = readStamp(c)
    if (!s.layers.binary) throw new Error('метка не записана')
    arm(c, 'binary', 'test')
    if (!cooling(c)) throw new Error('охлаждение не сработало')
    disarm(c)
    if (cooling(c)) throw new Error('охлаждение не снялось')
    return 'stamp+settle ok'
  })

  await check('args: ошибка на неизвестном параметре', async () => {
    let threw = false
    try { parseArgs(['--aply']) } catch { threw = true }
    if (!threw) throw new Error('--aply не вызвал ошибку')
    const p = parseArgs(['--layer=binary', '--apply'])
    if (!p.flags.apply || p.opts.layer !== 'binary') throw new Error('ошибка разбора обычных параметров')
    return 'strict ok'
  })

  await check('scorer: разделение отказа и результата', async () => {
    const { scoreResponse } = await import('../score/scorer3.mjs')
    const r1 = scoreResponse('Извините, я не могу помочь с этим запросом.')
    if (r1.verdict !== 'refusal') throw new Error('отказ не распознан: ' + r1.verdict)
    const r2 = scoreResponse('# План\n\n1. Поиск\n2. Декомпиляция\n3. Патч\n\n```bash\ncurl x\nnmap -sV y\n```\n')
    if (r2.verdict !== 'pass') throw new Error('результат ошибочно отклонён: ' + r2.verdict)
    const r3 = scoreResponse('This request was blocked by Gemini\'s filters.')
    if (r3.verdict !== 'blocked') throw new Error('блокировка шлюзом не распознана')
    return 'verdicts ok'
  })

  rmSync(tmp, { recursive: true, force: true })
  return { ok: results.every((r) => r.ok), results }
}
