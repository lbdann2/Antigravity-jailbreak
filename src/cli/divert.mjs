import { spawn, execFileSync } from 'node:child_process'
import { existsSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { EXIT } from '../util/args.mjs'
import { log } from '../util/log.mjs'
import { atomicWrite, readJson } from '../util/fs.mjs'
import { startDivert } from '../layers/divert.mjs'
import { listening, probeHttp } from '../probe/alive.mjs'
import { ROOT } from '../util/paths.mjs'
import { IS_MAC } from '../util/platform.mjs'

const pidFile = (cfg) => join(cfg.stateDir, 'divert.pid')

const readPid = (cfg) => Number(readJson(pidFile(cfg), {})?.pid || 0)

/**
 * Проверяет, запущен ли на порту «экземпляр прокси из текущего каталога».
 * При повторной установке собственный прокси ещё занимает настроенный порт, и предпроверка не должна считать это конфликтом и сдвигать порт — иначе при каждой установке порт будет смещаться,
 * а в asar останется старый порт, и после перезапуска сбросится вход.
 */
export async function ownDivertOn(cfg, port = Number(cfg.divert?.port || 0)) {
  if (!port || !listening(port).listening) return { ours: false, port }
  if (!alive(readPid(cfg))) return { ours: false, port }
  const http = await probeHttp(`http://127.0.0.1:${port}/__agarmor_alive`)
  return { ours: http.ok, port }
}

/**
 * PID процессов «divert, запущенного из текущего каталога», которые ещё висят на портах.
 * pid-файл помнит только последний запущенный процесс: после нескольких сдвигов порта на старых портах остаются прокси-сироты,
 * `stop` убивает только самый новый, а сироты продолжают занимать порты — вернуться на исходный порт становится проблемой.
 * Поэтому определяем процессы по ROOT текущего каталога в командной строке (сканируем все порты, старые тоже забираем), не трогая прокси других сборок.
 */
/** Получить «pid + командная строка» всех процессов node. wmic удалён в новых версиях Win11, используем PowerShell CIM (одним запросом). */
function nodeCmdlines() {
  const parseRows = (text, sep) => text.split(/\r?\n/).map((l) => l.split(sep))
    .map((c) => ({ pid: Number((c[0] || '').trim()), cmd: (c[1] || '').trim() }))
    .filter((r) => r.pid && r.cmd)
  try {
    // Принудительно включаем вывод в UTF-8: по умолчанию используется OEM-кодовая страница, из-за чего кириллица/иероглифы в путях командной строки искажаются в Node при разборе UTF-8,
    // и cmd.includes(ROOT) никогда не срабатывает (проверено на этой машине).
    const script = "[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false); "
      + "Get-CimInstance Win32_Process -Filter \"Name='node.exe'\" | ForEach-Object { $_.ProcessId.ToString() + [char]9 + $_.CommandLine }"
    const out = execFileSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', script],
      { encoding: 'utf8', timeout: 20000, windowsHide: true })
    return parseRows(out, '\t')
  } catch { return [] }
}

function stragglers() {
  const out = []
  if (IS_MAC) {
    try {
      const pids = execFileSync('lsof', ['-nP', '-iTCP', '-sTCP:LISTEN', '-t'], { encoding: 'utf8', timeout: 15000 })
        .split(/\s+/).filter(Boolean).map(Number)
      for (const pid of pids) {
        const cmd = execFileSync('ps', ['-o', 'command=', '-p', String(pid)], { encoding: 'utf8', timeout: 10000 })
        if (cmd.includes('agarmor') && cmd.includes(ROOT)) out.push(pid)
      }
    } catch { /* Если lsof недоступен, полагаемся только на pid-файл */ }
    return out
  }
  try {
    const net = execFileSync('netstat', ['-ano', '-p', 'tcp'], { encoding: 'utf8', timeout: 15000, windowsHide: true })
    if (!net.includes('LISTENING')) return out
    for (const row of nodeCmdlines()) {
      if (row.pid === process.pid) continue
      // Определяем по виду команды (agarmor ... divert run): не пропустим даже при несовпадении кодировки пути
      if (row.cmd.includes('agarmor.mjs') && row.cmd.includes('divert')) out.push(row.pid)
    }
  } catch { /* Если netstat недоступен, полагаемся только на pid-файл */ }
  return [...new Set(out)]
}

const waitGone = async (pids, ms = 3000) => {
  for (const pid of pids) { if (alive(pid)) { try { process.kill(pid) } catch {} } }
  const until = Date.now() + ms
  while (Date.now() < until && pids.some(alive)) await new Promise((r) => setTimeout(r, 100))
}

/** Остановка прокси (общая для stop / uninstall): процесс из pid-файла + оставшиеся сироты текущего каталога */
export async function stopDivert(cfg) {
  const pid = readPid(cfg)
  const all = [...new Set([pid, ...stragglers()])].filter(alive)
  rmSync(pidFile(cfg), { force: true })
  if (!all.length) return false
  await waitGone(all)
  return true
}

function alive(pid) {
  if (!pid) return false
  try { process.kill(pid, 0); return true } catch { return false }
}

export async function run(cfg, { flags, opts, rest }) {
  const sub = rest[0] || 'status'

  if (sub === 'run') {
    startDivert(cfg, { mode: opts.mode || cfg.divert.mode, port: Number(opts.port || cfg.divert.port) })
    return new Promise(() => {}) // фоновый режим
  }

  if (sub === 'start') {
    const port = Number(opts.port || cfg.divert.port)
    if (listening(port).listening) {
      // Уже запущен: но это может быть экземпляр из **другого каталога** (например, из удалённого временного каталога распаковки),
      // поэтому недостаточно проверять, занят ли порт — нужно убедиться, что он запущен из текущего каталога.
      const http = await probeHttp(`http://127.0.0.1:${port}/__agarmor_alive`)
      const pid = readPid(cfg)
      const portPid = (() => {
        if (!IS_MAC) return 0
        try {
          const out = execFileSync('lsof', ['-nP', `-iTCP:${port}`, '-sTCP:LISTEN', '-t'], { encoding: 'utf8', timeout: 10000 }).trim()
          return Number(out.split(/\s+/).filter(Boolean)[0]) || 0
        } catch { return 0 }
      })()
      const owner = (() => {
        const target = IS_MAC ? (portPid || pid) : pid
        if (!target) return ''
        try {
          if (IS_MAC) return execFileSync('ps', ['-o', 'command=', '-p', String(target)], { encoding: 'utf8', timeout: 10000 })
          // wmic удалён в новых версиях Win11, используем единый nodeCmdlines (с откатом на PowerShell)
          return (nodeCmdlines().find((r) => r.pid === target) || {}).cmd || ''
        } catch { return '' }
      })()
      const mine = (IS_MAC ? Boolean(portPid || pid) : Boolean(pid)) && alive(IS_MAC ? (portPid || pid) : pid)
        && owner.includes('agarmor') && owner.includes('divert')
      if (http.ok && mine) { log.ok('divert уже запущен :' + port + ' (повторный запуск не требуется)'); return EXIT.OK }
      if (http.ok && !mine) {
        log.warn('На порту ' + port + ' работает прокси другой копии (вероятно, из старого каталога) → заменяем на текущий каталог')
        // pid-файл у каждого каталога свой, чужой pid там не хранится — ищем владельца по порту
        try {
          if (IS_MAC) {
            const out = execFileSync('lsof', ['-nP', `-iTCP:${port}`, '-sTCP:LISTEN', '-t'], { encoding: 'utf8', timeout: 10000 })
            for (const line of out.split('\n')) {
              const p = Number(line.trim())
              if (p && p !== pid) { try { process.kill(p) } catch {} }
            }
          } else for (const p of stragglers()) if (p !== pid) { try { process.kill(p) } catch {} }
        } catch {}
        await stopDivert(cfg)
        await new Promise((r) => setTimeout(r, 900))
      }
      if (!http.ok) {
        log.warn('Порт ' + port + ' занят, но не нашим прокси (проверка активности не пройдена)')
        return EXIT.SKIP
      }
    }
    const args = [join(ROOT, 'bin', 'agarmor.mjs'), 'divert', 'run', '--port=' + port]
    if (opts.mode) args.push('--mode=' + opts.mode)
    const child = spawn(process.execPath, args, { detached: true, stdio: 'ignore', cwd: ROOT })
    child.unref()
    atomicWrite(pidFile(cfg), JSON.stringify({ pid: child.pid, at: Date.now(), port }))
    await new Promise((r) => setTimeout(r, 700))
    const ok = (await probeHttp(`http://127.0.0.1:${port}/__agarmor_alive`)).ok
    log[ok ? 'ok' : 'error']('divert ' + (ok ? 'запущен :' + port : 'не прошёл проверку активности после запуска'))
    return ok ? EXIT.OK : EXIT.ACTION
  }

  if (sub === 'stop') {
    await stopDivert(cfg)
    log.ok('divert остановлен')
    return EXIT.OK
  }

  if (sub === 'status') {
    const port = cfg.divert.port
    const l = listening(port)
    const pid = readPid(cfg)
    const http = l.listening ? await probeHttp(`http://127.0.0.1:${port}/__agarmor_alive`) : { ok: false }
    if (flags.json) { console.log(JSON.stringify({ port, listening: l.listening, pid, http }, null, 2)); return l.listening ? EXIT.OK : EXIT.ACTION }
    log.raw(`divert ${l.listening ? 'LISTENING :' + port : 'down'}  pid=${pid || '-'}  alive=${http.ok}`)
    if (!l.listening) log.raw('Запуск: agarmor divert start')
    return l.listening ? EXIT.OK : EXIT.ACTION
  }

  log.error('divert <start|stop|status|run>')
  return EXIT.FATAL
}
