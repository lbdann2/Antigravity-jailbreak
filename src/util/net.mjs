// Проверка порта и автоматический сдвиг на следующий свободный
//
// Предыстория инцидента: порт по умолчанию 50100 на некоторых машинах занят другим ПО (на практике ArmouryCrate.Service.exe),
// из-за чего divert start падает с EADDRINUSE, а скрипт установки откатывает asar с ошибкой «прокси не запускается» — пользователь видит
// «установка упала на полпути». Правильно: **до** записи перенаправления в asar проверить доступность порта, при занятости сдвинуться на свободный порт
// и записать новый порт в конфиг (без BOM), чтобы asar и прокси использовали один и тот же порт.
import { createServer } from 'node:net'
import { join } from 'node:path'
import { writeJson } from './fs.mjs'
import { ROOT } from './paths.mjs'

/** Можно ли сейчас забиндить этот порт (если да — свободен, сразу освобождаем) */
export function portFree(port, host = '127.0.0.1', timeoutMs = 700) {
  return new Promise((resolve) => {
    const srv = createServer()
    let done = false
    const finish = (v) => { if (done) return; done = true; try { srv.close() } catch {} ; resolve(v) }
    const timer = setTimeout(() => finish(false), timeoutMs)
    timer.unref && timer.unref()
    srv.once('error', () => { clearTimeout(timer); finish(false) })
    srv.once('listening', () => { clearTimeout(timer); finish(true) })
    try { srv.listen(port, host) } catch { clearTimeout(timer); finish(false) }
  })
}

/** Найти свободный порт начиная со start; если не найдено — вернуть null */
export async function findFreePort(start, tries = 40, host = '127.0.0.1') {
  for (let p = Number(start); p < Number(start) + tries; p++) {
    if (await portFree(p, host)) return p
  }
  return null
}

/**
 * Гарантировать доступность порта divert:
 *  - значение из конфига свободно → { port, changed:false }
 *  - занят → сдвиг на свободный порт; при apply=true записываем новый порт в agarmor.config.json (UTF-8 без BOM)
 *  - ни одного не найдено → { port:null, error }
 */
export async function ensureFreePort(cfg, { apply = false, host = '127.0.0.1' } = {}) {
  const want = Number(cfg.divert?.port ?? 50100)
  if (await portFree(want, host)) return { port: want, changed: false, free: true }
  const next = await findFreePort(want + 1, 40, host)
  if (!next) return { port: null, changed: false, free: false, error: 'no-free-port' }
  if (apply) {
    const p = join(ROOT, 'agarmor.config.json')
    // Записываем только поля, редактируемые пользователем; не пишем в конфиг абсолютные пути, вычисленные в рантайме (hostRoot/stateDir/...)
    const plain = {
      divert: { ...(cfg.divert || {}), port: next },
      badge: cfg.badge || { enabled: true },
      banner: cfg.banner || { enabled: true },
      freeze: cfg.freeze || { enabled: true },
      healRetry: cfg.healRetry ?? true,
      hook: cfg.hook || { stopBudget: 1 },
      rules: cfg.rules || { maxBytes: 24576 },
      ensure: cfg.ensure || { settleMs: 180000 },
      watermark: cfg.watermark || { enabled: false },
    }
    writeJson(p, plain) // atomicWrite пишет в utf8 без BOM
  }
  return { port: next, changed: true, free: true, previous: want }
}
