// app: перезапуск хоста. Должен идти через WMI — в короткоживущей консоли дочерний GUI-процесс Start-Process будет убит вместе с ней
import { EXIT } from '../util/args.mjs'
import { log } from '../util/log.mjs'
import { isRunning, killApp, launchApp } from '../util/launch.mjs'
import { join, dirname } from 'node:path'
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { status as ideStatus, rollback as ideRollback } from '../layers/ide.mjs'
import { listening } from '../probe/alive.mjs'
import { IS_MAC, appBundleOf } from '../util/platform.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const BIN = join(HERE, '..', '..', 'bin', 'agarmor.mjs')

/** Шлюз согласованности перенаправления: когда asar указывает на localhost, прокси должен работать.
 *  Этот шлюз предотвращает ситуацию «asar перенаправлен на 127.0.0.1, прокси не запущен → 502 при инициализации аккаунта → сброс входа».
 *  Возвращает { ok, note } */
async function ensureDivertAlive(cfg) {
  const st = ideStatus(cfg)
  if (!st.local) return { ok: true, note: 'asar не перенаправлен, прокси не требуется' }
  const port = cfg.divert?.port ?? 50100
  const alive = () => Boolean(listening(port).listening || listening(port).listening)
  if (alive()) return { ok: true, note: 'прокси работает' }

  log.warn(`asar указывает на 127.0.0.1:${port}, но прокси не запущен — прямой запуск приложения сбросит вход, сначала поднимаем прокси`)
  try {
    const child = spawn(process.execPath, [BIN, 'divert', 'start'], {
      cwd: join(HERE, '..', '..'), detached: true, stdio: 'ignore', windowsHide: true,
    })
    child.unref()
  } catch (e) {
    log.error('Не удалось запустить прокси: ' + e.message)
  }
  for (let i = 0; i < 24; i++) {
    await new Promise((r) => setTimeout(r, 250))
    if (alive()) return { ok: true, note: 'прокси запущен автоматически' }
  }
  return { ok: false, note: 'не удалось поднять прокси' }
}

export async function run(cfg, { flags, opts, rest }) {
  const sub = rest[0] || 'status'
  // На macOS передаётся .app bundle (для open -a), на Windows — exe
  const exe = IS_MAC ? appBundleOf(cfg.hostRoot || '') : join(cfg.hostRoot || '', 'Antigravity.exe')

  if (sub === 'status') {
    log.raw('app ' + (isRunning() ? 'запущен' : 'не запущен'))
    return EXIT.OK
  }
  if (sub === 'stop') {
    killApp()
    log.ok('Остановлен')
    return EXIT.OK
  }
  if (sub === 'start' || sub === 'restart') {
    // Если нужен CDP, а приложение уже запущено: в режиме одного экземпляра повторный start лишь активирует старое окно и порт не откроется,
    // поэтому нужно сначала завершить процесс и запустить заново (иначе badge check / e2e не получат CDP).
    const wantsCdp = Boolean(opts.cdp)
    const cdpAlive = wantsCdp && Boolean(listening(Number(opts.cdp)).listening)
    if (isRunning() && (sub === 'restart' || (wantsCdp && !cdpAlive))) {
      killApp()
      await new Promise((r) => setTimeout(r, 2500))
    }

    // В начале проходим шлюз согласованности: лучше откатиться к состоянию без защиты, чем запустить приложение без доступа к аккаунту
    const g = await ensureDivertAlive(cfg)
    if (!g.ok) {
      log.warn('Прокси не удалось восстановить → сначала возвращаем официальный оригинал asar (броня снята, но вход сохранится)')
      try {
        const r = ideRollback(cfg)
        log.warn('asar восстановлен: ' + (r.ok ? 'ok' : (r.why || 'failed')))
      } catch (e) { log.error('Не удалось восстановить asar: ' + e.message) }
    } else {
      log.info(g.note)
    }

    const args = opts.cdp ? ['--remote-debugging-port=' + opts.cdp] : []
    const r = launchApp(exe, args)
    log.ok('Запущен pid=' + r.pid + (opts.cdp ? ' (CDP ' + opts.cdp + ')' : ''))
    return EXIT.OK
  }
  log.error('app <status|start|stop|restart>')
  return EXIT.FATAL
}
