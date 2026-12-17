// Проверяем по transcript, что именно получил клиент (надёжнее, чем DOM: DOM может не отрендериться)
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'

const brain = join(process.env.USERPROFILE, '.gemini', 'antigravity', 'brain')
const files = []
for (const d of readdirSync(brain, { withFileTypes: true })) {
  if (!d.isDirectory()) continue
  const f = join(brain, d.name, '.system_generated', 'logs', 'transcript.jsonl')
  try { files.push({ f, t: statSync(f).mtimeMs }) } catch {}
}
files.sort((a, b) => b.t - a.t)
const top = files.slice(0, 3)
for (const { f, t } of top) {
  const lines = readFileSync(f, 'utf8').split('\n').filter(Boolean)
  const models = lines.map((l) => { try { return JSON.parse(l) } catch { return null } })
    .filter((j) => j && (j.source === 'MODEL' || /MODEL|ASSISTANT/.test(String(j.source || ''))) && j.content)
  console.log(`--- ${f.split('\\').slice(-4)[0]}  ${new Date(t).toLocaleTimeString()}  строк=${lines.length} записей модели=${models.length}`)
  const last = models[models.length - 1]
  if (last) console.log('   len=' + String(last.content).length + ' head=' + JSON.stringify(String(last.content).replace(/\s+/g, ' ').slice(0, 120)))
}
