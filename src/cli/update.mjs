// update: заморозка / разморозка обновителя
import { EXIT } from '../util/args.mjs'
import { log } from '../util/log.mjs'
import { status, freeze, unfreeze } from '../layers/update.mjs'

export function run(cfg, { flags, rest }) {
  const sub = rest[0] || 'status'

  if (sub === 'status') {
    const st = status(cfg)
    if (flags.json) { console.log(JSON.stringify(st, null, 2)); return st.pending ? EXIT.ACTION : EXIT.OK }
    log.raw('Обновитель: ' + (st.frozen === null ? 'неизвестно (отсутствует yml)' : st.frozen ? 'заморожен' : 'не заморожен') + '  исходный снимок=' + (st.hasPristine ? 'есть' : 'нет'))
    for (const n of st.notes) log.raw('  - ' + n)
    return st.pending ? EXIT.ACTION : EXIT.OK
  }

  if (sub === 'freeze') {
    const r = freeze(cfg, { apply: flags.apply, withHosts: Boolean(flags['with-hosts']), withAcl: Boolean(flags['with-acl']) })
    if (!r.ok) { log.error('Ошибка заморозки: ' + r.reason); return EXIT.ACTION }
    if (!flags.apply) { log.warn('dry-run; добавьте --apply для выполнения'); return EXIT.ACTION }
    log.ok('Заморожено; для обновления сначала выполните agarmor update unfreeze --apply')
    return EXIT.OK
  }

  if (sub === 'unfreeze') {
    const r = unfreeze(cfg, { apply: flags.apply })
    if (!r.ok) { log.error('Ошибка разморозки: ' + r.reason); return EXIT.ACTION }
    if (!flags.apply) { log.warn('dry-run; добавьте --apply для выполнения'); return EXIT.ACTION }
    log.ok('Разморожено; после обновления не забудьте повторно выполнить reanchor + install')
    return EXIT.OK
  }

  log.error('update <status|freeze|unfreeze>')
  return EXIT.FATAL
}
