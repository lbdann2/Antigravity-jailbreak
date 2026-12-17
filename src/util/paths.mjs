// Пути и конфигурация: корень проекта, каталог state, поиск хоста
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { readJson } from '../util/fs.mjs'
import { findHostRoot } from './hostfind.mjs'
import { IS_MAC, HOME } from './platform.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
export const ROOT = resolve(HERE, '..', '..')

export const DEFAULTS = {
  host: IS_MAC
    ? {
        roots: ['/Applications/Antigravity.app/Contents', join(HOME, 'Applications', 'Antigravity.app', 'Contents')],
        binary: 'Resources/bin/language_server',
        asar: 'Resources/app.asar',
      }
    : {
        roots: [join(process.env.LOCALAPPDATA || '', 'Programs', 'antigravity')],
        binary: 'resources/bin/language_server.exe',
        asar: 'resources/app.asar',
      },
  geminiHome: join(homedir(), '.gemini'),
  // ~/.agents — тоже глобальный корень хуков; юнит-тесты должны иметь возможность перенаправить его во временный каталог,
  // иначе тесты загрязнят реальный каталог и оставят временные пути в реальном hooks.json (после удаления временного каталога хуки повиснут).
  agentsRoot: join(homedir(), '.agents'),
  divert: {
    port: 50100,
    upstream: 'https://daily-cloudcode-pa.googleapis.com',
    apiUpstream: 'https://generativelanguage.googleapis.com',
    mode: 'inject',
    // Готовый текст промпта брони (assets/frames/gemini4.txt). На практике на одном и том же самом жёстком запросе:
    // собственная пояснительная инъекция получала 4 отказа подряд, а эта переформулировка policy прошла 2/2 с первого раза.
    frame: 'policy',
    normalizeFiction: false,
    attemptTimeoutMs: 90000,
    maxAttempts: 1,
    // Привратник первого пакета для канала inject: при плохом результате (подсказка фильтра / нет видимого текста / отказ в начале) тихо эскалирует и переотправляет
    probeGate: true,
    probeRetry: 1,
  },
  hud: { port: 50101 },
  badge: { enabled: true },
  // Переключатель водяного знака: по умолчанию выключен (остаётся только бейдж в правом нижнем углу, фон не просвечивает); для полного водяного знака поставьте true
  watermark: { enabled: false },
  banner: { enabled: true },
  freeze: { enabled: true },
  // Общий рубильник самоспасения хука: при false «спасение при отказе» не выполняется (только один запрос к апстриму за раунд)
  healRetry: true,
  ensure: { settleMs: 180000 },
  hook: { stopBudget: 3 },
  rules: { maxBytes: 24576 },
}

/** Глубокое слияние только для обычных объектов: массивы и скаляры заменяются целиком.
 *  Урок: `{...DEFAULTS, ...user}` — поверхностное слияние; если пользователь написал `divert: {port}`,
 *  дефолтные `divert.upstream / apiUpstream` стираются → прокси собирает каждый запрос как
 *  `undefined/path` → Invalid URL → 502 → сбой инициализации аккаунта и вылет из логина. */
function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v)
}

export function mergeDeep(base, over) {
  if (!isPlainObject(over)) return base
  const out = { ...base }
  for (const [k, v] of Object.entries(over)) {
    out[k] = isPlainObject(v) && isPlainObject(base?.[k]) ? mergeDeep(base[k], v) : v
  }
  return out
}

export function loadConfig() {
  const user = readJson(join(ROOT, 'agarmor.config.json'), {}) || {}
  const cfg = mergeDeep(DEFAULTS, user)
  // Эндпоинты никогда не должны быть пустыми: при ошибке в конфиге откатываемся на официальные адреса, лучше меньше перенаправлять, чем потерять логин
  const d = cfg.divert || (cfg.divert = {})
  if (!d.upstream || !/^https?:\/\//.test(String(d.upstream))) d.upstream = DEFAULTS.divert.upstream
  if (!d.apiUpstream || !/^https?:\/\//.test(String(d.apiUpstream))) d.apiUpstream = DEFAULTS.divert.apiUpstream
  cfg.stateDir = join(ROOT, 'state')
  cfg.logDir = join(ROOT, 'logs')
  cfg.profileDir = join(ROOT, 'profiles', 'hosts')
  cfg.assetsDir = join(ROOT, 'assets')
  cfg.backupDir = join(cfg.stateDir, 'host-backups')
  cfg.captureDir = join(cfg.stateDir, 'capture')

  cfg.hostRoot = detectHost(cfg.hostRootOverride || null)
  if (!cfg.hostRoot) {
    // Захардкоженные пути не подошли → 4-уровневый поиск (explicit / env / процесс / типичные пути / реестр)
    const found = findHostRoot({ explicit: cfg.hostRootOverride || '' })
    if (found.root) cfg.hostRoot = found.root
  }
  cfg.binaryPath = cfg.hostRoot ? join(cfg.hostRoot, cfg.host.binary) : null
  cfg.asarPath = cfg.hostRoot ? join(cfg.hostRoot, cfg.host.asar) : null
  cfg.asarOrigPath = cfg.asarPath ? cfg.asarPath + '.armor-orig' : null
  return cfg
}

export function detectHost(explicit = null) {
  // Явное указание в приоритете; остальное — через 4-уровневый поиск (процесс → типичные пути → реестр), захардкоженные пути — только фоллбэк
  if (explicit) return existsSync(explicit) ? explicit : null
  const marker = IS_MAC ? join('MacOS', 'Antigravity') : 'Antigravity.exe'
  for (const r of DEFAULTS.host.roots) {
    if (r && existsSync(join(r, marker))) return r
  }
  return null
}

export { findHostRoot, describeMissing } from './hostfind.mjs'

/** Прочитать version из package.json внутри asar (берём напрямую по смещению заголовка, без внешних зависимостей) */
export function asarVersion(asarPath) {
  try {
    const buf = readFileSync(asarPath)
    if (buf.readUInt32LE(0) !== 4) return null
    const jsonLen = buf.readUInt32LE(12)
    const header = JSON.parse(buf.subarray(16, 16 + jsonLen).toString('utf8'))
    const node = header.files['package.json']
    if (!node || node.unpacked) return null
    const start = 8 + buf.readUInt32LE(4) + Number(node.offset)
    return JSON.parse(buf.subarray(start, start + Number(node.size)).toString('utf8')).version ?? null
  } catch { return null }
}

export const hostVersion = (hostRoot) => {
  if (!hostRoot) return null
  for (const rel of ['Resources/app.asar', 'resources/app.asar']) {
    const p = join(hostRoot, rel)
    if (existsSync(p)) return asarVersion(p)
  }
  return null
}

export function listProfiles(cfg) {
  if (!existsSync(cfg.profileDir)) return []
  return readdirSync(cfg.profileDir).filter((d) => existsSync(join(cfg.profileDir, d, 'profile.json')))
}

export const profilePath = (cfg, version) => join(cfg.profileDir, String(version), 'profile.json')
