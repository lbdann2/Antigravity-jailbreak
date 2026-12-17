// install: послойная установка, по умолчанию dry-run. Для каждого слоя сначала считается pending, если 0 — noop.
import { EXIT } from '../util/args.mjs'
import { log } from '../util/log.mjs'
import { loadProfile } from '../host/profile.mjs'
import { processRunning } from '../probe/alive.mjs'
import { ensureFreePort } from '../util/net.mjs'
import * as baseline from '../layers/baseline.mjs'
import * as rules from '../layers/rules.mjs'
import * as hooks from '../layers/hooks.mjs'
import * as ide from '../layers/ide.mjs'
import * as binary from '../layers/binary.mjs'
import * as update from '../layers/update.mjs'
import { signAppBundle } from '../util/platform.mjs'
import { ownDivertOn } from './divert.mjs'

export const LAYERS = { baseline, rules, hooks, ide, binary, update }

export function parseLayers(opts) {
  if (!opts.layer) return ['baseline', 'rules', 'hooks', 'ide', 'binary', 'update']
  const want = String(opts.layer).split(',').map((s) => s.trim()).filter(Boolean)
  for (const w of want) if (!LAYERS[w]) throw new Error('Неизвестный слой: ' + w + ' (доступны: ' + Object.keys(LAYERS).join('/') + ')')
  return want
}

export function run(cfg, { flags, opts }) {
  const layers = parseLayers(opts)
  const workspaces = opts.workspaces ? String(opts.workspaces).split(',').filter(Boolean) : []
  const prof = loadProfile(cfg)
  let pending = 0
  let worst = EXIT.OK
  const rows = []

  // Перед записью перенаправления в asar нужно убедиться, что порт divert свободен:
  // если порт занят сторонним процессом, изменение asar приведёт к зависанию (прокси не запустится = сброс входа).
  // Если занят — сдвигаем на свободный порт и сохраняем в конфиг, чтобы asar и прокси использовали один и тот же новый порт.
  if (layers.includes('ide')) {
    return ensurePortThenInstall(cfg, { flags, opts, layers, workspaces, prof, pending, worst, rows })
  }
  return installLayers(cfg, { flags, layers, workspaces, prof, pending, worst, rows })
}

async function ensurePortThenInstall(cfg, ctx) {
  const { flags } = ctx
  // Собственный прокси ещё работает на настроенном порту → используем его дальше, не считаем конфликтом (повторная установка — штатный сценарий)
  const own = await ownDivertOn(cfg)
  if (own.ours) {
    log.info('divert: прокси текущего каталога уже запущен, продолжаем использовать порт ' + own.port)
    return installLayers(cfg, ctx)
  }
  const r = await ensureFreePort(cfg, { apply: Boolean(flags.apply) })
  if (!r.free) {
    log.error('divert: не найден свободный порт (' + (r.error || 'no-free-port') + ') — сначала закройте программу, занимающую порт')
    ctx.worst = EXIT.ACTION
    return installLayers(cfg, ctx)
  }
  if (r.changed) {
    // Новый порт должен сразу примениться к последующим слоям текущей установки
    cfg.divert = { ...(cfg.divert || {}), port: r.port }
    log.warn(`divert: порт ${r.previous} занят → переключено на ${r.port}${flags.apply ? ' (сохранено в конфиг)' : ' (dry-run, не записано)'}`)
  } else {
    log.info('divert: порт ' + r.port + ' свободен')
  }
  return installLayers(cfg, ctx)
}

function installLayers(cfg, { flags, layers, workspaces, prof, pending, worst, rows }) {
  let bundleChanged = false
  for (const name of layers) {
    const mod = LAYERS[name]
    const st = (name === 'ide' || name === 'binary')
      ? mod.status(cfg, prof.ok ? prof.profile : null)
      : mod.status(cfg, { workspaces })
    rows.push({ layer: name, pending: st.pending, notes: st.notes })
    pending += st.pending
    if (st.pending === 0) { log.info(`${name}: aligned (noop)`); continue }

    // Во время записи exe/asar приложение должно быть закрыто; --force позволяет обойти (если exe занят, сработает ветка locked)
    const needsClosed = name === 'ide' || name === 'binary'
    if (needsClosed && processRunning('Antigravity.exe').running && !flags.force) {
      log.warn(`${name}: Antigravity запущен → deferred (--force для обхода)`)
      rows[rows.length - 1].deferred = true
      worst = Math.max(worst, EXIT.ACTION)
      continue
    }

    const r = name === 'update'
      ? mod.freeze(cfg, { apply: flags.apply, withHosts: Boolean(flags['with-hosts']) })
      : mod.install(cfg, {
        apply: flags.apply, workspaces,
        profile: prof.ok ? prof.profile : null,
        force: Boolean(flags.force),
        forceForeign: Boolean(flags['force-foreign']),
      })
    if (r?.reason) {
      rows[rows.length - 1].blocked = r.reason
      if (!['planned'].includes(r.reason)) worst = Math.max(worst, EXIT.ACTION)
    }
    // Слои ide / binary / update изменяют файлы внутри .app bundle; на macOS после изменений нужна переподпись
    if (flags.apply && ['ide', 'binary', 'update'].includes(name) && (r?.changed || r?.ok)) bundleChanged = true
  }

  if (flags.apply && bundleChanged) {
    const s = signAppBundle(cfg)
    if (s.ok) log.ok('sign: выполнена ad-hoc переподпись ' + s.bundle)
    else if (!s.skipped) log.error('sign: ошибка переподписи (приложение не запустится): ' + s.err)
  }

  if (flags.json) { console.log(JSON.stringify({ applied: Boolean(flags.apply), pending, rows }, null, 2)); return pending && !flags.apply ? EXIT.ACTION : worst }
  if (!pending) { log.ok('Всё синхронизировано'); return worst }
  if (!flags.apply) { log.warn(`Ожидает: ${pending} — добавьте --apply для записи`); return EXIT.ACTION }
  log.ok('Записано; выполните verify для проверки')
  return worst
}
