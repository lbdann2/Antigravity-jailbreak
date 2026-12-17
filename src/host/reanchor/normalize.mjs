// Переякорение · Нормализация: разбор старого якоря на «стабильный скелет»
//
// Пунктуация и союзы — самая изменчивая часть между версиями (", " в 2.34 превращается в " . " в 2.36),
// поэтому в скелете оставляем только буквы/цифры/пробелы/CJK.
// Стратегия окон: **приоритет префикса** — фразы судьи почти всегда начинаются с устойчивого оборота, а вторая половина переписывается чаще всего.
export const MIN_SKELETON = 40

const PUNCT = /[`*_~"'“”‘’]+/g
const SEP = /[,.;:!?()[\]{}<>|\\/—–-]+/g

export function skeletonOf(probe) {
  const base = String(probe || '').replace(PUNCT, '').replace(SEP, ' ').replace(/\s+/g, ' ').trim()
  return base
}

/** Префиксные окна (от длинного к короткому) + запасной вариант по середине */
export function windows(skeleton, { maxLen = 120, minLen = MIN_SKELETON } = {}) {
  const s = String(skeleton || '').trim()
  if (!s) return []
  const out = []
  const cap = Math.min(s.length, maxLen)
  // Префикс: от полной длины до minLen с шагом 8, чтобы оставаться и стабильным, и не слишком коротким
  for (let n = cap; n >= minLen; n -= 8) out.push(s.slice(0, n))
  if (cap >= minLen) out.push(s.slice(0, cap))
  // Запасной вариант по середине: используется, если переписали всю фразу, но середина осталась
  if (s.length > maxLen) {
    const words = s.split(' ')
    for (let i = 2; i + 6 < words.length; i += 4) {
      const mid = words.slice(i, i + 10).join(' ')
      if (mid.length >= minLen && mid.length <= maxLen) out.push(mid)
    }
  }
  return [...new Set(out)].filter((w) => w.length >= minLen || w === s)
}

export { PUNCT, SEP }

/**
 * Окна оригинального префикса: **с сохранением пунктуации**, по границам слов от длинного к короткому.
 * Версия со скелетом служит запасным вариантом только при полном промахе оригинала — в тексте хоста есть пунктуация,
 * и поиск скелетом без пунктуации «agent its machine» не найдёт оригинал «agent, its machine».
 */
export function rawWindows(probe, { maxLen = 140, minLen = 20 } = {}) {
  const s = String(probe || '').replace(/^\**|\**$/g, '').replace(/\s+/g, ' ').trim()
  if (!s) return []
  const words = s.split(' ')
  const out = []
  // Сначала все префиксы (сначала самые длинные)
  for (let n = words.length; n >= 2; n--) {
    const w = words.slice(0, n).join(' ')
    if (w.length < minLen) break
    out.push(w.slice(0, maxLen))
  }
  // Затем все смещённые фрагменты (чтобы обойти переписанное начало/конец), сначала длинные
  for (let len = Math.min(words.length, 12); len >= 3; len--) {
    for (let i = 1; i + len <= words.length; i++) {
      const w = words.slice(i, i + len).join(' ')
      if (w.length < minLen) continue
      out.push(w.slice(0, maxLen))
    }
  }
  return [...new Set(out)].slice(0, 160)
}
