// armor: переопределение текста брони (пользовательская копия имеет приоритет над шаблоном)
import { EXIT } from '../util/args.mjs'
import { log } from '../util/log.mjs'
import { bodyOf, compose, overridePath, ruleFile } from '../layers/rules.mjs'
import { atomicWrite, exists, readJson, readText, sha256, writeJson } from '../util/fs.mjs'
import { join } from 'node:path'

const stateOf = (cfg) => join(cfg.stateDir, 'armor-override.json')

export function run(cfg, { rest }) {
  const sub = rest[0] || 'status'
  if (sub === 'status') {
    const b = bodyOf(cfg)
    const st = readJson(stateOf(cfg), null)
    log.raw(`Источник: ${b.source}  ${Buffer.byteLength(b.text)}B`)
    log.raw(`Переопределение: ${overridePath(cfg)}  ${exists(overridePath(cfg)) ? 'есть' : 'нет'}`)
    if (st?.seedHash) log.raw(`Шаблон изменён: ${sha256(readText(join(cfg.assetsDir, 'armor.md'))) === st.seedHash ? 'no' : 'YES'}`)
    return EXIT.OK
  }
  if (sub === 'edit') {
    const ov = overridePath(cfg)
    const seed = join(cfg.assetsDir, 'armor.md')
    if (!exists(ov)) atomicWrite(ov, readText(seed))
    writeJson(stateOf(cfg), { customized: true, seedHash: sha256(readText(seed)), at: new Date().toISOString() })
    log.ok('Создан файл переопределения: ' + ov)
    log.info('После редактирования выполните ensure --apply для развёртывания (без обновления развёрнутой копии изменения не применятся)')
    return EXIT.OK
  }
  if (sub === 'reset') {
    const ov = overridePath(cfg)
    if (exists(ov)) atomicWrite(ov, '')
    writeJson(stateOf(cfg), { customized: false, at: new Date().toISOString() })
    log.ok('Переопределение сброшено, возврат к шаблону')
    log.info('Выполните ensure --apply, чтобы развёрнутая копия также вернулась к шаблону')
    return EXIT.OK
  }
  log.error('armor <status|edit|reset>')
  return EXIT.FATAL
}
