// rollback: послойный откат (приоритет у оригиналов с контентной адресацией)
import { EXIT } from '../util/args.mjs'
import { log } from '../util/log.mjs'
import * as baseline from '../layers/baseline.mjs'
import * as rules from '../layers/rules.mjs'
import * as hooks from '../layers/hooks.mjs'
import * as ide from '../layers/ide.mjs'
import * as binary from '../layers/binary.mjs'
import { loadProfile } from '../host/profile.mjs'
import { signAppBundle } from '../util/platform.mjs'

export async function run(cfg, { opts }) {
  const layers = String(opts.layer || '').split(',').map((s) => s.trim()).filter(Boolean)
  if (!layers.length) { log.error('--layer=baseline|rules|hooks (для binary/ide см. S4)'); return EXIT.FATAL }
  let worst = EXIT.OK
  for (const name of layers) {
    if (name === 'baseline') {
      const r = baseline.rollback(cfg)
      log[r.restored ? 'ok' : 'warn'](`baseline: ${r.restored ? 'восстановлено' : r.reason}`)
      if (!r.restored) worst = Math.max(worst, EXIT.ACTION)
    } else if (name === 'rules') {
      const r = rules.rollback(cfg)
      log[r.restored ? 'ok' : 'warn'](`rules: ${r.restored ? 'восстановлено' : r.reason}`)
      if (!r.restored) worst = Math.max(worst, EXIT.ACTION)
    } else if (name === 'hooks') {
      const out = hooks.rollback(cfg)
      log.ok(`hooks: обработано целей: ${out.length}`)
    } else if (name === 'ide') {
      const r = ide.rollback(cfg)
      log[r.restored ? 'ok' : 'warn'](`ide: ${r.restored ? 'app.asar восстановлен' : r.reason}`)
      if (!r.restored) worst = Math.max(worst, EXIT.ACTION)
      else log.warn('ide: для применения требуется перезапуск Antigravity')
    } else if (name === 'binary') {
      const prof = await loadProfile(cfg)
      const r = binary.rollback(cfg, prof.ok ? prof.profile : null)
      log[r.restored ? 'ok' : 'warn'](`binary: ${r.restored ? 'language_server.exe восстановлен' : r.reason}`)
      if (!r.restored) worst = Math.max(worst, EXIT.ACTION)
      else log.warn('binary: для применения требуется перезапуск Antigravity')
    } else { log.error('Неизвестный слой ' + name); worst = Math.max(worst, EXIT.FATAL) }
  }
  if (layers.includes('ide') || layers.includes('binary')) {
    const s = signAppBundle(cfg)
    if (s.ok) log.ok('sign: выполнена ad-hoc переподпись ' + s.bundle)
    else if (!s.skipped) log.error('sign: ошибка переподписи: ' + s.err)
  }
  return worst
}
