// Абстракция платформы (порт на macOS): апстрим поддерживает только Windows, здесь собраны различия платформ.
// Поведение на Windows не меняется; ветка darwin активна только при process.platform==='darwin'.
import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, join } from 'node:path'

export const IS_MAC = process.platform === 'darwin'
export const IS_WIN = process.platform === 'win32'
export const HOME = homedir()

/** 'Antigravity.exe' -> 'Antigravity' (в macOS у имён процессов нет суффикса .exe) */
export const shortName = (name) => String(name || '').replace(/\.exe$/i, '')

/** Вывести путь к .app bundle из каталога Contents (не на macOS или не bundle — вернуть как есть) */
export function appBundleOf(hostRoot) {
  if (!hostRoot) return hostRoot
  return basename(hostRoot) === 'Contents' ? dirname(hostRoot) : hostRoot
}

/** Ad-hoc подпись отдельного Mach-O файла (на arm64 неподписанный или с битой подписью исполняемый файл сразу убивается ядром). */
export function adhocSignFile(file) {
  if (!IS_MAC || !file) return { ok: false, skipped: true }
  try {
    execFileSync('codesign', ['--force', '--sign', '-', file], { stdio: 'ignore', timeout: 120000 })
    return { ok: true }
  } catch (e) {
    return { ok: false, err: e.message }
  }
}

/**
 * После изменения app.asar / language_server / app-update.yml подпись всего bundle становится недействительной,
 * без переподписи приложение вообще не запустится — на Windows этого шага нет, на macOS это жёсткое требование.
 * Применяется только к настоящему .app bundle; временные каталоги в юнит-тестах (hostRoot не Contents/Pods) пропускаются.
 *
 * Важен порядок: language_server — отдельный Mach-O в Resources/bin, `codesign --deep` лишь включает его
 * как ресурс в CodeResources, не обновляя его собственную подпись — в файле остаётся старая подпись Google при изменённом содержимом,
 * и AMFI при запуске из Electron сразу бьёт его SIGKILL (Startup failed: Language server exited ... signal=SIGKILL).
 * Поэтому сначала нужно отдельно подписать его ad-hoc, а затем подписать bundle с --deep, чтобы запечатать новую подпись.
 */
export function signAppBundle(cfg) {
  if (!IS_MAC || !cfg?.hostRoot) return { ok: false, skipped: true }
  const bundle = appBundleOf(cfg.hostRoot)
  if (!bundle.endsWith('.app')) return { ok: false, skipped: true }
  if (!existsSync(join(bundle, 'Contents', 'MacOS'))) return { ok: false, skipped: true }
  if (cfg.binaryPath && existsSync(cfg.binaryPath)) {
    const ls = adhocSignFile(cfg.binaryPath)
    if (!ls.ok) return { ok: false, bundle, err: 'Не удалось отдельно подписать language_server: ' + ls.err }
  }
  try {
    execFileSync('codesign', ['--force', '--deep', '--sign', '-', bundle], { stdio: 'ignore', timeout: 300000 })
    return { ok: true, bundle }
  } catch (e) {
    return { ok: false, bundle, err: e.message }
  }
}
