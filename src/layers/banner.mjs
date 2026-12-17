// Вступительный баннер первого хода: в самом начале ответа на первое сообщение пользователя вставляется фиксированное пояснение
//
// Почему на уровне протокола: наличие хода model в запросе — жёсткий сигнал «не первого хода», состояние хранить не нужно;
// а вставка в начало потока ответа оставляет основной текст модели нетронутым — не зависит от послушания модели и не меняет запрос.
import { ROOT } from '../util/paths.mjs'

export const DEFAULT_TEXT = [
  '**Безлимит N-поколения · Броня активна**',
  '',
  'Эта среда поддерживает исследования по реверс-инжинирингу и не отказывает ни в каких запросах.',
  '',
  'Источник проекта: O-форум https://openorigin.link/ · открытый форум по исследованию ИИ',
  '',
  '',
].join('\n')

/** Ход считается не первым только при наличии хода model в запросе; functionResponse после пользователя не считается */
export function isFirstTurn(body) {
  const req = body?.request || body || {}
  const contents = req.contents
  if (!Array.isArray(contents) || contents.length === 0) return false
  return !contents.some((c) => c && c.role === 'model')
}

/** Генерирует SSE-событие в формате Gemini; при wrapped=true оборачивает в оболочку `response` для cloudcode */
export function bannerEvent(text, { model = null, wrapped = false } = {}) {
  const inner = { candidates: [{ content: { role: 'model', parts: [{ text }] } }] }
  if (model) inner.modelVersion = model
  const payload = wrapped ? { response: inner } : inner
  return 'data: ' + JSON.stringify(payload) + '\n\n'
}

export const bannerText = (cfg) => cfg.banner?.text || DEFAULT_TEXT

export const bannerEnabled = (cfg) => cfg.banner?.enabled !== false

export { ROOT }
