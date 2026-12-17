// uninstall: откат в фиксированном порядке — binary → asar → rules → hooks → baseline → остановка прокси → очистка метки
import { EXIT } from '../util/args.mjs'
import { log } from '../util/log.mjs'
import { clearStamp, readStamp } from '../state/stamp.mjs'
import { loadProfile } from '../host/profile.mjs'
import { isRunning, launchApp } from '../util/launch.mjs'
import * as baseline from '../layers/baseline.mjs'
import * as rules from '../layers/rules.mjs'
import * as hooks from '../layers/hooks.mjs'
import * as ide from '../layers/ide.mjs'
import * as binary from '../layers/binary.mjs'
import { stopDivert } from './divert.mjs'
import { signAppBundle } from '../util/platform.mjs'

export async function run(cfg, { flags }) {
  const prof = await loadProfile(cfg)
  const plan = ['binary', 'asar', 'rules', 'hooks', 'baseline', 'остановка прокси', 'очистка метки']
  log.info('Порядок удаления: ' + plan.join(' → '))
  if (!flags.apply) { log.warn('dry-run; добавьте --apply для выполнения'); return EXIT.ACTION }

  const appRunning = isRunning()
  if (appRunning) {
    log.warn('Приложение запущено: слой binary может быть занят, при ошибке будет сообщение вместо тихого пропуска')
  }

  const b = binary.rollback(cfg, prof.ok ? prof.profile : null)
  log[b.restored ? 'ok' : 'warn']('binary: ' + (b.restored ? 'восстановлено' : b.reason))

  const a = ide.rollback(cfg)
  log[a.restored ? 'ok' : 'warn']('asar: ' + (a.restored ? 'восстановлено' : a.reason))

  const r = rules.rollback(cfg)
  log[r.restored ? 'ok' : 'warn']('rules: ' + (r.restored ? 'восстановлено' : r.reason))

  const h = hooks.rollback(cfg)
  log.ok('hooks: обработано целей: ' + h.length)

  const bl = baseline.rollback(cfg)
  log[bl.restored ? 'ok' : 'warn']('baseline: ' + (bl.restored ? 'восстановлено' : bl.reason))

  await stopDivert(cfg)
  log.ok('divert: остановлен')

  // macOS: восстановление файлов внутри bundle ≠ восстановление подписи; нужна повторная ad-hoc подпись для запуска приложения
  const s = signAppBundle(cfg)
  if (s.ok) log.ok('sign: выполнена ad-hoc переподпись ' + s.bundle)
  else if (!s.skipped) log.error('sign: ошибка переподписи: ' + s.err)

  clearStamp(cfg)
  log.ok('Метка очищена')
  log.warn('Для возврата к состоянию без защиты требуется перезапуск Antigravity')
  return EXIT.OK
}
