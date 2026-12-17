// Байтовые утилиты: единственная реализация патчей равной длины.
//
// Три жёстких правила (итоги ревью A1/A2/A5):
//  - Длина любой замены должна быть <= оригинала, разница добивается пробелами, длина файла и структура PE не меняются
//  - Якорь уровня предложения **не должен содержать перенос строки** (иначе абзац сплющится); с переносами — только построчный режим
//  - После сортировки все правки не должны пересекаться; пересечения отбрасываются (полное вложение) или обрезаются (частичное), с учётом в счётчиках
export const SPACE = 0x20
export const NL = 0x0a

/** Сформировать замену равной длины; если не помещается, вернуть null */
export function equalLength(find, repl) {
  const f = Buffer.from(find, 'utf8')
  const r = Buffer.from(repl, 'utf8')
  if (r.length > f.length) return null
  return Buffer.concat([r, Buffer.alloc(f.length - r.length, SPACE)])
}

export function lineBounds(buf, at) {
  let a = at
  while (a > 0 && buf[a - 1] !== NL) a--
  let b = at
  while (b < buf.length && buf[b] !== NL) b++
  return [a, b]
}

export function countOccurrences(buf, needle) {
  const b = Buffer.from(needle, 'utf8')
  let i = 0, n = 0
  for (;;) { const k = buf.indexOf(b, i); if (k < 0) break; n++; i = k + 1 }
  return n
}

/**
 * Собрать правки (без записи).
 * mode: 'substring' заменяет только совпавшую строку; 'line' расширяет на всю строку (длина строки не более maxLine)
 * Возвращает { edits, skipped, reasons }
 */
export function collectEdits(buf, entries, { mode = 'substring', maxLine = 1400 } = {}) {
  const edits = []
  const reasons = []
  let skipped = 0
  for (const [idx, e] of (entries || []).entries()) {
    const probe = String(e.probe ?? '')
    if (!probe) { skipped++; reasons.push('empty-probe'); continue }
    const repl = String(e.repl ?? '')
    const hasNewline = probe.includes('\n')
    if (mode === 'substring' && hasNewline) {
      // A2: якорь уровня предложения содержит перенос строки → заполнение пробелами съест \n, пропускаем явно
      skipped++
      reasons.push('probe-has-newline:' + probe.slice(0, 24))
      continue
    }
    const pbuf = Buffer.from(probe, 'utf8')
    const rbytes = Buffer.byteLength(repl, 'utf8')
    let i = 0
    for (;;) {
      const k = buf.indexOf(pbuf, i)
      if (k < 0) break
      i = k + 1
      if (mode === 'line') {
        const [a, b] = lineBounds(buf, k)
        if (b - a > maxLine) {
          if (rbytes > pbuf.length) { skipped++; reasons.push('line-too-long'); continue }
          edits.push({ from: k, to: k + pbuf.length, repl, entry: idx })
        } else {
          if (rbytes > b - a) { skipped++; reasons.push('line-fit'); continue }
          edits.push({ from: a, to: b, repl, entry: idx })
        }
      } else {
        if (rbytes > pbuf.length) { skipped++; reasons.push('fit'); continue }
        edits.push({ from: k, to: k + pbuf.length, repl, entry: idx })
      }
    }
  }
  return { edits, skipped, reasons }
}

/**
 * Разрешение пересечений (A1). Вход должен быть отсортирован по возрастанию from.
 * Полностью вложенные → отбрасываем меньшие; частично пересекающиеся → обрезаем предыдущую до начала следующей; остальные оставляем.
 * Возвращает { edits, dropped, clipped }
 */
export function resolveOverlaps(edits) {
  const sorted = [...edits].sort((a, b) => a.from - b.from || a.to - b.to)
  const out = []
  let dropped = 0
  let clipped = 0
  for (const e of sorted) {
    const prev = out[out.length - 1]
    if (!prev) { out.push({ ...e }); continue }
    if (e.from >= prev.to) { out.push({ ...e }); continue }
    // Пересечение
    if (e.to <= prev.to) { dropped++; continue }        // Полностью внутри предыдущего
    prev.to = e.from                                  // Обрезать
    clipped++
    if (prev.to - prev.from < 1) { out.pop(); dropped++ }
    out.push({ ...e })
    // После обрезки может не поместиться — это проверит этап равной длины при apply
  }
  return { edits: out, dropped, clipped }
}

/** Применить правки (без изменения входного буфера); не поместившиеся правки остаются как есть и учитываются в счётчике */
export function applyEdits(buf, edits) {
  const out = Buffer.from(buf)
  let applied = 0
  let unfit = 0
  for (const e of edits) {
    const span = e.to - e.from
    const r = Buffer.from(e.repl, 'utf8')
    if (r.length > span) { unfit++; continue }
    Buffer.concat([r, Buffer.alloc(span - r.length, SPACE)]).copy(out, e.from)
    applied++
  }
  return { out, applied, unfit }
}

export function diffRanges(a, b) {
  if (a.length !== b.length) return { sameLength: false, ranges: [], bytes: 0, span: null }
  const ranges = []
  let i = 0
  while (i < a.length) {
    if (a[i] !== b[i]) {
      const s = i
      while (i < a.length && a[i] !== b[i]) i++
      ranges.push([s, i])
    } else i++
  }
  const bytes = ranges.reduce((n, [s, e]) => n + (e - s), 0)
  return { sameLength: true, ranges, bytes, span: ranges.length ? [ranges[0][0], ranges[ranges.length - 1][1]] : null }
}

/** Полностью ли покрыты изменённые диапазоны запланированными интервалами */
export function changesWithin(diff, edits) {
  const outside = []
  for (const [s, e] of diff.ranges) {
    const covered = edits.some((ed) => s >= ed.from && e <= ed.to)
    if (!covered) outside.push([s, e])
  }
  return outside
}
