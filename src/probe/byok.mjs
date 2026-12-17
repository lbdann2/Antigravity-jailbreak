// Обнаружение BYOK (только чтение, мягкий сигнал)
//
// Начиная с 2.38.0 хост поддерживает BYOK (Settings > Models > API Keys); локальные диалоги и commit message
// идут напрямую через публичный Gemini Developer API, **минуя cloud_code_endpoint** — то есть при включенном BYOK
// перенаправление asar / формирование исходящих запросов / патчи судьи exe не участвуют в цепочке. Кроме того, автоотката нет:
// при исчерпании лимита ключа все падает целиком, и пользователь легко может списать это на нестабильность «брони».
//
// Здесь только «увидел — сообщил», без красного флага: включение BYOK — законный выбор, просто нужно знать цену.
// Отсутствие совпадений не означает, что BYOK выключен (если ключ хранится в хранилище учетных данных ОС, в локальных файлах может не быть ни слова).
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'

const NEEDLE = 'byok'
const MAX_FILE = 4 * 1024 * 1024

function hasToken(file) {
  try {
    if (!existsSync(file) || statSync(file).size > MAX_FILE) return false
    return readFileSync(file).includes(Buffer.from(NEEDLE))
  } catch { return false }
}

/** Возвращает { detected, hits: [файлы...] }; если не найдено — не угадывает */
export function detectByok(userDataDir) {
  const hits = []
  if (!userDataDir) return { detected: false, hits }
  const plain = ['app_storage.json', 'Preferences', 'Local State']
  for (const f of plain) if (hasToken(join(userDataDir, f))) hits.push(f)
  const ldb = join(userDataDir, 'Local Storage', 'leveldb')
  try {
    for (const n of readdirSync(ldb)) {
      if (!/\.(log|ldb)$/.test(n)) continue
      if (hasToken(join(ldb, n))) hits.push('Local Storage/leveldb/' + n)
    }
  } catch { /* Нет такого каталога — ничего страшного */ }
  return { detected: hits.length > 0, hits }
}

export function byokNote(r) {
  if (!r?.detected) return ''
  return 'BYOK включен: локальные диалоги идут через публичный Gemini Developer API в обход локального перенаправления (L3/L4/L5 не перехватывают); чтобы использовать только подписку, удалите ключ'
}
