import { readFileSync, writeFileSync } from 'node:fs'

const p = 'C:/Users/Administrator/Desktop/Бесконечное-N-поколение-Antigravity/Бесконечное-N-поколение-Antigravity/src/layers/divert.mjs'
let s = readFileSync(p, 'utf8')

// 1) При запуске определить и вывести маршрут исходящего трафика
s = s.replace(
  "  const server = createServer(async (req, res) => {",
  "  const egress = resolveEgress(cfg)\n  say('EGRESS ' + describeEgress(egress))\n  if (egress.kind === 'direct') say('EGRESS-WARN Прямое подключение: когда системный прокси выключен и divert.proxy не настроен, запросы аккаунта могут истекать по таймауту')\n\n  const server = createServer(async (req, res) => {",
)

// 2) Передать egress во все исходящие вызовы
s = s.split('{ say })').join('{ say, egress })')
s = s.split('shaped, res)').join('shaped, res, { egress })')
s = s.split('shaped, attemptTimeoutMs)').join('shaped, attemptTimeoutMs, egress)')

writeFileSync(p, s)
console.log('patched:', s.includes('EGRESS ') && s.includes('{ say, egress }'))
