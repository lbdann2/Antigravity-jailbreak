// Запуск хоста: обязательно через WMI Create.
// Подводный камень: GUI-дочерний процесс, запущенный через Start-Process из текущей сессии (короткоживущий pwsh на каждую команду),
// будет убит при завершении консольного job-объекта, что выглядит как «приложение тихо закрылось, main.log пуст».
// На macOS такой проблемы нет: `open -a <bundle> --args ...` запускается через launchd, процесс отвязан от терминала.
import { execFileSync } from 'node:child_process'
import { IS_MAC, shortName } from './platform.mjs'

export function launchApp(exePath, extraArgs = []) {
  if (IS_MAC) {
    // exePath может быть .app bundle или Contents/MacOS/Antigravity — приводим к bundle
    const i = exePath.indexOf('.app/')
    const bundle = i >= 0 ? exePath.slice(0, i + 4) : exePath
    execFileSync('open', ['-a', bundle, '--args', ...extraArgs], { encoding: 'utf8', timeout: 30000 })
    let pid = null
    try { pid = Number(execFileSync('pgrep', ['-x', 'Antigravity'], { encoding: 'utf8', timeout: 10000 }).trim().split(/\s+/)[0]) || null } catch {}
    return { pid }
  }
  const line = ['"' + exePath + '"', ...extraArgs].join(' ')
  const args = [
    '-NoProfile', '-NonInteractive', '-Command',
    `$r = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{ CommandLine = '${line}' }; $r.ProcessId`,
  ]
  const out = execFileSync('powershell.exe', args, { encoding: 'utf8', timeout: 30000 }).trim()
  return { pid: Number(out) || null }
}

export function isRunning(name = 'Antigravity.exe') {
  if (IS_MAC) {
    try {
      const out = execFileSync('pgrep', ['-x', shortName(name)], { encoding: 'utf8', timeout: 10000 }).trim()
      return Boolean(out)
    } catch { return false }
  }
  try {
    const out = execFileSync('tasklist', ['/FI', `IMAGENAME eq ${name}`, '/NH'], { encoding: 'utf8' })
    return /\.exe/i.test(out) && !/no tasks/i.test(out)
  } catch { return false }
}

export function killApp(names = ['Antigravity.exe', 'language_server.exe']) {
  for (const n of names) {
    if (IS_MAC) {
      try { execFileSync('pkill', ['-x', shortName(n)], { stdio: 'ignore' }) } catch {}
    } else {
      try { execFileSync('taskkill', ['/IM', n, '/F'], { stdio: 'ignore' }) } catch {}
    }
  }
}
