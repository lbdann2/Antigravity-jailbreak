// Исходящий маршрут: по какому пути divert отправляет запросы в апстрим.
//
// Контекст инцидента (механизм из диагностики на 12-м этаже форума действует и в этом репозитории):
//   После того как asar перенаправил `--cloud_code_endpoint` на localhost, **запросы учётной записи** вроде `loadCodeAssist` тоже идут через наш прокси;
//   раньше мы умели только прямое подключение. Если у пользователя Clash TUN и выключен системный прокси Windows (ProxyEnable=0),
//   прямые соединения из node не обязательно перехватываются TUN -> таймаут 15 с -> 502 -> приложение зависает на обмене OAuth-токена,
//   что выглядит как «нет сети при входе». Поэтому ищем выход по цепочке «конфиг -> переменные окружения -> системный прокси -> напрямую» и пишем результат в лог.
import { execFileSync } from 'node:child_process'
import { connect as netConnect } from 'node:net'
import { connect as tlsConnect } from 'node:tls'
import { IS_MAC } from '../util/platform.mjs'

export const DIRECT = { kind: 'direct', url: '' }

export function parseProxyUrl(raw) {
  if (!raw) return null
  let s = String(raw).trim()
  if (!s) return null
  if (!/^[a-z]+:\/\//i.test(s)) s = 'http://' + s
  try {
    const u = new URL(s)
    if (!/^https?:$/.test(u.protocol)) return null   // socks / PAC пока не поддерживаются, явно возвращаем null вместо угадывания
    if (!u.hostname || !u.port) return null
    return { kind: 'http', url: `${u.protocol}//${u.hostname}:${u.port}` }
  } catch { return null }
}

const defaultExec = (args) => execFileSync('reg', args, { encoding: 'utf8', windowsHide: true, timeout: 3000 })

/** Читает «системный прокси»: на Windows через реестр Internet Settings, на macOS через scutil --proxy. Если передан run — разбирает по старой схеме (для юнит-тестов). */
export function systemProxy({ run } = {}) {
  if (!run && IS_MAC) {
    try {
      const out = execFileSync('scutil', ['--proxy'], { encoding: 'utf8', timeout: 3000 })
      const get = (name) => {
        const m = String(out).match(new RegExp('^\\s*' + name + '\\s*:\\s*(.+)$', 'm'))
        return m ? m[1].trim() : ''
      }
      const enabled = get('HTTPSEnable') === '1' || get('HTTPEnable') === '1'
      if (!enabled) return null
      const host = get('HTTPSProxy') || get('HTTPProxy')
      const port = get('HTTPSProxy') ? get('HTTPSPort') : get('HTTPPort')
      if (!host || !port) return null
      return parseProxyUrl(`http://${host}:${port}`)
    } catch { return null }
  }
  const exec = run || defaultExec
  try {
    const out = exec(['query', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings'])
    const get = (name) => {
      const m = String(out).match(new RegExp(name + '\\s+REG_\\w+\\s+(.+)'))
      return m ? m[1].trim() : ''
    }
    if (get('ProxyEnable') !== '0x1') return null
    const server = get('ProxyServer')
    if (!server) return null
    const part = server.includes('=')
      ? ((server.split(';').find((p) => /^https=/i.test(p)) || server.split(';').find((p) => /^http=/i.test(p)) || '').split('=')[1])
      : server
    return parseProxyUrl(part)
  } catch { return null }
}

/** Наша собственная приватная переменная выхода: отделена от HTTPS_PROXY пользователя во избежание двойного проксирования */
export const PRIVATE_ENV = 'AGARMOR_UPSTREAM_PROXY'

/** Проверяет, не указывает ли этот адрес прокси на нас самих (50100) — на себя нужно идти напрямую, иначе петля */
export function isSelfProxy(p, port = 50100) {
  if (!p?.url) return false
  try {
    const u = new URL(p.url)
    const host = u.hostname.replace(/^\[|\]$/g, '')
    if (!['127.0.0.1', 'localhost', '::1', '0.0.0.0'].includes(host)) return false
    return Number(u.port || 80) === Number(port)
  } catch { return false }
}

/** Явный конфиг > приватная переменная > HTTPS_PROXY > системный прокси > напрямую (при совпадении с собой всегда понижается до прямого) */
export function resolveEgress(cfg = {}, env = process.env, deps = {}) {
  const port = cfg.divert?.port || 50100
  const explicit = cfg.divert?.proxy
  if (explicit === 'direct' || explicit === false) return { ...DIRECT, why: 'config:direct' }
  const fromCfg = parseProxyUrl(explicit)
  if (fromCfg) return selfGuard({ ...fromCfg, why: 'config' }, port)

  const fromPrivate = parseProxyUrl(env[PRIVATE_ENV])
  if (fromPrivate) return selfGuard({ ...fromPrivate, why: 'private-env' }, port)

  const fromEnv = parseProxyUrl(env.HTTPS_PROXY || env.https_proxy || env.HTTP_PROXY || env.http_proxy)
  if (fromEnv) return selfGuard({ ...fromEnv, why: 'env' }, port)

  const fromSys = systemProxy(deps)
  if (fromSys) return selfGuard({ ...fromSys, why: 'system' }, port)

  return { ...DIRECT, why: 'fallback-direct' }
}

function selfGuard(e, port) {
  if (!isSelfProxy(e, port)) return e
  return { ...DIRECT, why: e.why + ':self-loop' }
}

export function describeEgress(e) {
  return e.kind === 'direct' ? `direct(${e.why})` : `${e.url}(${e.why})`
}

/** Предупреждение о риске двойного проксирования: начиная с 2.39 клиент сам читает системный прокси, и если мы тоже читаем — получается два слоя */
export function egressRisk(e) {
  if (e.why === 'env' || e.why === 'system') {
    return `выход ${e.why} может наложиться на системный прокси самого клиента (с 2.39 клиент читает системный прокси); при нестабильности задайте ${PRIVATE_ENV} или divert.proxy=direct`
  }
  return ''
}

/** Создаёт TLS-туннель к host:port через HTTP-прокси (CONNECT) */
export function tunnelViaProxy(proxyUrl, host, port, timeoutMs = 20000) {
  const p = new URL(proxyUrl)
  return new Promise((resolve, reject) => {
    const sock = netConnect({ host: p.hostname, port: Number(p.port || 80) })
    let done = false
    const fail = (e) => { if (done) return; done = true; clearTimeout(timer); try { sock.destroy() } catch {} ; reject(e) }
    const timer = setTimeout(() => fail(new Error('proxy-connect-timeout')), timeoutMs)
    timer.unref && timer.unref()

    sock.on('error', fail)
    sock.on('connect', () => {
      sock.write(`CONNECT ${host}:${port} HTTP/1.1\r\nHost: ${host}:${port}\r\nProxy-Connection: keep-alive\r\n\r\n`)
    })
    let buf = ''
    const onData = (chunk) => {
      buf += chunk.toString('latin1')
      if (!buf.includes('\r\n\r\n')) return
      sock.removeListener('data', onData)
      const line = buf.split('\r\n')[0] || ''
      const m = line.match(/^HTTP\/1\.[01]\s+(\d{3})/)
      const code = m ? Number(m[1]) : 0
      if (code !== 200) { return fail(new Error('proxy-connect-' + (code || 'bad'))) }
      clearTimeout(timer)
      if (done) return
      done = true
      const tls = tlsConnect({ socket: sock, servername: host })
      tls.on('error', reject)
      tls.once('secureConnect', () => resolve(tls))
    }
    sock.on('data', onData)
  })
}
