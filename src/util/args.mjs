// Аргументы: принимаем только белый список, неизвестные параметры вызывают ошибку (чтобы не пропускать тихие опечатки вроде --aply)
export const FLAGS = new Set([
  'apply', 'json', 'force', 'force-foreign', 'dry', 'with-acl', 'clean', 'with-hosts',
  'help', 'version', 'all', 'verbose',
])
export const OPTS = new Set([
  'layer', 'workspaces', 'attempts', 'target', 'gate-mode', 'accept', 'accept-all',
  'dir', 'out', 'host', 'patches', 'limit', 'mode', 'port', 'id', 'cdp',
])

export class ArgError extends Error {}

export function parseArgs(argv) {
  const flags = {}
  const opts = {}
  const rest = []
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (!a.startsWith('--')) { rest.push(a); continue }
    const body = a.slice(2)
    const eq = body.indexOf('=')
    if (eq > 0) {
      const k = body.slice(0, eq)
      if (!OPTS.has(k)) throw new ArgError(`unknown option --${k}`)
      opts[k] = body.slice(eq + 1)
      continue
    }
    if (FLAGS.has(body)) { flags[body] = true; continue }
    if (OPTS.has(body)) {
      const v = argv[i + 1]
      if (v === undefined || v.startsWith('--')) throw new ArgError(`--${body} needs a value`)
      opts[body] = v
      i++
      continue
    }
    throw new ArgError(`unknown flag --${body}`)
  }
  return { flags, opts, rest }
}

/** Соглашение о кодах выхода: 0 норма · 1 требует действий · 2 фатально · 3 пропуск/охлаждение */
export const EXIT = { OK: 0, ACTION: 1, FATAL: 2, SKIP: 3 }

export const USAGE = `agarmor <command> [options]

  status   [--json]                     Полная проверка всех слоёв
  verify   [--json] [--layer=]          Аудит
  doctor   [--json]                     Проверка окружения
  host probe [--json]                   Профиль хоста / живучесть якорей / проверка формы
  install  [--apply] [--layer=]         Послойная установка (по умолчанию dry-run)
  ensure   [--apply] [--force]          Идемпотентное самовосстановление
  rollback --layer=                      Откат одного слоя
  uninstall [--apply]                   Полное удаление
  reanchor [--accept=|--accept-all]     Конвейер перепривязки якорей
  divert   <start|stop|status>          Прокси перенаправления
  rules    <audit|disarm>               Точка инъекции правил
  armor    <status|edit|reset>          Точка переопределения текста брони
  probe    <bank|measure|alive> [--gate-mode=observe|enforce]
  selftest                              Самопроверка упаковки / хуков / конечного автомата

Коды выхода: 0 норма · 1 требует действий · 2 фатально · 3 пропуск`
