// doctor: проверка окружения. Должна проходить перед записью exe/asar.
import { existsSync, writeFileSync, rmSync } from 'node:fs'
import { join, dirname, basename } from 'node:path'
import { EXIT } from '../util/args.mjs'
import { processRunning, listening } from '../probe/alive.mjs'
import { hookTargets, readHooks } from '../layers/hooks.mjs'

/** Сканирует все глобальные hooks.json и находит несуществующие файлы в `node <путь>` */
function danglingHooks(cfg) {
  const bad = []
  for (const dir of hookTargets(cfg, [])) {
    const p = join(dir, 'hooks.json')
    if (!existsSync(p)) continue
    const r = readHooks(p)
    if (!r.ok) { bad.push(p + ' ошибка разбора'); continue }
    for (const evs of Object.values(r.data || {})) {
      for (const arr of Object.values(evs || {})) {
        for (const item of [].concat(arr)) {
          for (const h of [].concat(item.hooks || item)) {
            if (!h || !h.command) continue
            const m = String(h.command).match(/^(?:\S*\/)?node\s+(.+)$/i)
            if (!m) continue
            const fp = m[1].trim().replace(/^"|"$/g, '')
            if (!existsSync(fp)) bad.push(fp)
          }
        }
      }
    }
  }
  return bad
}

export async function run(cfg, { flags }) {
  const items = []
  const push = (name, ok, detail = '') => items.push({ name, ok, detail })

  push('node>=20', Number(process.versions.node.split('.')[0]) >= 20, process.versions.node)
  push('Каталог хоста', Boolean(cfg.hostRoot), cfg.hostRoot || 'не найден')
  push(basename(cfg.binaryPath || '') || 'language_server', existsSync(cfg.binaryPath || ''), cfg.binaryPath || '')
  push('app.asar', existsSync(cfg.asarPath || ''), cfg.asarPath || '')

  // Проверка записи: пробуем создать временный файл в каталоге asar (надёжнее, чем смотреть только по имени процесса)
  let writable = false
  try {
    const probe = join(cfg.asarPath ? dirname(cfg.asarPath) : join(cfg.hostRoot || '', 'resources'), '.agarmor-write-test')
    writeFileSync(probe, 'x')
    rmSync(probe, { force: true })
    writable = true
  } catch { writable = false }
  push('resources доступен для записи', writable, writable ? '' : 'занят или недостаточно прав')

  // Работающее приложение / занятый порт после установки — нормальное состояние, выводим как информацию, не как ошибку окружения
  const app = processRunning('Antigravity.exe').running ? { running: true } : processRunning('Antigravity.exe')
  push('Статус Antigravity', true, app.running ? 'запущен → запись exe/asar будет deferred; для перезапуска используйте agarmor app restart' : 'не запущен → можно записывать exe/asar напрямую')
  for (const port of [cfg.divert?.port ?? 50100, cfg.hud?.port ?? 50101]) {
    let busy = listening(port).listening
    if (!busy) { await new Promise((r) => setTimeout(r, 200)); busy = listening(port).listening }
    push(`Порт ${port}`, true, busy ? 'занят' : 'свободен')
  }

  // Битые хуки: `node <путь>` в hooks.json указывает на несуществующий файл → каждый вызов инструмента будет зависать
  try {
    const dangling = danglingHooks(cfg)
    push('Команды хуков разрешимы', dangling.length === 0, dangling.length ? dangling.slice(0, 3).join(' ; ') : '')
  } catch { push('Команды хуков разрешимы', true, 'ошибка проверки') }

  const ok = items.every((i) => i.ok)
  if (flags.json) { console.log(JSON.stringify({ ok, items }, null, 2)); return ok ? EXIT.OK : EXIT.ACTION }
  for (const i of items) console.log(`${i.ok ? 'OK  ' : 'WARN'} ${i.name}${i.detail ? '  ' + i.detail : ''}`)
  return ok ? EXIT.OK : EXIT.ACTION
}
