// Загрузка вложения Release (имя в UTF-8, в обход слоя кодировки PowerShell)
// Использование: node scripts/upload-asset.mjs <releaseTag> <filePath> [assetName]
// Токен берётся из gh auth token или из переменной окружения GITHUB_TOKEN
import { readFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { basename } from 'node:path'

const [tag, file, nameArg] = process.argv.slice(2)
if (!tag || !file) { console.error('Использование: node scripts/upload-asset.mjs <tag> <file> [assetName]'); process.exit(2) }

const repo = process.env.GH_REPO || 'Minglink/Antigravity-jailbreak'
const token = process.env.GITHUB_TOKEN || execFileSync('gh', ['auth', 'token'], { encoding: 'utf8' }).trim()
const name = nameArg || basename(file)
const api = (p) => `https://api.github.com/repos/${repo}${p}`
const H = { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'User-Agent': 'agarmor-upload' }

// Получаем id релиза
const rel = await (await fetch(api(`/releases/tags/${tag}`), { headers: H })).json()
if (!rel.id) { console.error('Не найден release: ' + tag); process.exit(1) }

// Сначала удаляем с таким же именем (GitHub не принимает дубликаты имён)
for (const a of rel.assets || []) {
  if (a.name === name) {
    await fetch(api(`/releases/assets/${a.id}`), { method: 'DELETE', headers: H })
    console.log('Удаление старого вложения с тем же именем: ' + a.name)
  }
}

// Загрузка: для name используем encodeURIComponent — это единственный правильный способ кодирования UTF-8
const url = `https://uploads.github.com/repos/${repo}/releases/${rel.id}/assets?name=${encodeURIComponent(name)}`
console.log('Запрошенное имя: ' + name)
console.log('После кодирования: ' + encodeURIComponent(name))
const body = readFileSync(file)
const res = await fetch(url, { method: 'POST', headers: { ...H, 'Content-Type': 'application/zip' }, body })
const out = await res.json()
if (!res.ok) { console.error('Ошибка загрузки ' + res.status + ': ' + JSON.stringify(out)); process.exit(1) }
console.log('Сохранено на GitHub как: ' + out.name)
console.log('Размер: ' + Math.round(out.size / 1024) + 'KB')
console.log('Прямая ссылка: ' + out.browser_download_url)
