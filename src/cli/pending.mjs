// Заглушка для S2–S5: честно сообщает, что «ещё не реализовано», без имитации работы
import { EXIT } from '../util/args.mjs'
import { log } from '../util/log.mjs'

const PLAN = {
  install: 'S2/S3/S4 — послойная установка (по умолчанию dry-run)',
  ensure: 'S4 — идемпотентное самовосстановление',
  rollback: 'S4 — послойный откат',
  uninstall: 'S5 — полный откат изменений',
  reanchor: 'S4 — конвейер перепривязки якорей',
  divert: 'S3 — локальное перенаправление',
  rules: 'S2 — точка инъекции правил',
  armor: 'S2 — переопределение текста брони',
}

export function run(cfg, cmd, { flags }) {
  const stage = PLAN[cmd] || 'неизвестно'
  log.warn(`${cmd}: ещё не реализовано (${stage})`)
  log.info('Готово: status / verify / doctor / host probe / probe bank|measure|alive / selftest')
  return flags.json ? console.log(JSON.stringify({ cmd, implemented: false, stage })) : EXIT.ACTION
}
