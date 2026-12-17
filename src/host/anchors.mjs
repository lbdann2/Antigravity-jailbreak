// Якоря: поиск, совпадение, проверка равной длины, планирование в три прохода, разрешение перекрытий
//
// Порядок трёх проходов проверен исторически, объединять их нельзя: строки, изменённые блочными/фразовыми патчами, меняют буквальные границы фиксированных строк и построчных якорей.
//   Проход A: целый безопасный блок + построчные/фразовые патчи (перекрытия разрешаются внутри, A1)
//   Проход B: таблица фиксированных строк                      (повторный поиск по результату A)
//   Проход C: построчная таблица                              (повторный поиск по результату A+B, позиции в строках уже изменились)
import { applyEdits, collectEdits, countOccurrences, equalLength, resolveOverlaps } from '../util/bytes.mjs'

export function anchorStats(buf, probe) {
  const hits = countOccurrences(buf, probe)
  return { probe: String(probe || '').slice(0, 48), hits }
}

/** Блочный патч: оба якоря (начала и конца) должны присутствовать, а замена должна помещаться по длине */
export function blockFit(buf, block) {
  if (!block?.startAnchor || !block?.endAnchor || !block?.replacement) return { ok: false, why: 'block-incomplete' }
  const s = buf.indexOf(Buffer.from(block.startAnchor, 'utf8'))
  const e0 = buf.indexOf(Buffer.from(block.endAnchor, 'utf8'))
  if (s < 0) return { ok: false, why: 'start-anchor-missing' }
  if (e0 < s) return { ok: false, why: 'end-anchor-missing' }
  const end = e0 + Buffer.byteLength(block.endAnchor, 'utf8')
  const span = end - s
  const fit = equalLength(buf.subarray(s, end).toString('utf8'), block.replacement)
  if (!fit) return { ok: false, why: 'too-long', span, need: Buffer.byteLength(block.replacement, 'utf8') }
  return { ok: true, span, from: s, to: end }
}

/**
 * Планирует все правки (без записи). Возвращает { edits, report, total }.
 * report.block явно указывает ok/why — TOO LONG больше не пропускается молча (A5).
 */
export function planEdits(buf, profile) {
  const maxLine = profile?.binary?.maxLine ?? 1400
  const report = {
    block: { ok: false, why: 'none' },
    sentences: 0, sentenceSkipped: 0, sentenceReasons: [],
    fixed: 0, fixedSkipped: 0, line: 0, lineSkipped: 0,
    overlapsDropped: 0, overlapsClipped: 0,
    misses: [],
  }
  const totalEntries =
    (profile?.blockReplacement ? 1 : 0) +
    (profile?.sentencePatches?.length || 0) +
    (profile?.fixedPatches?.length || 0) +
    (profile?.linePatches?.length || 0)

  // Проход A
  const a = []
  if (profile?.blockReplacement) {
    const bf = blockFit(buf, profile.blockReplacement)
    report.block = bf
    if (bf.ok) a.push({ from: bf.from, to: bf.to, repl: profile.blockReplacement.replacement })
  }
  const sentences = collectEdits(buf, profile?.sentencePatches || [], { mode: 'substring' })
  for (const e of sentences.edits) e.entry = 1000 + e.entry
  report.sentences = sentences.edits.length
  report.sentenceSkipped = sentences.skipped
  report.sentenceReasons = sentences.reasons
  for (const p of profile?.sentencePatches || []) {
    if (countOccurrences(buf, p.probe) === 0) report.misses.push('sentence:' + String(p.probe).slice(0, 40))
  }
  a.push(...sentences.edits)
  const ra = resolveOverlaps(a)
  report.overlapsDropped += ra.dropped
  report.overlapsClipped += ra.clipped
  const afterA = applyEdits(buf, ra.edits).out

  // Проход B
  const b = collectEdits(afterA, profile?.fixedPatches || [], { mode: 'substring' })
  for (const e of b.edits) e.entry = 2000 + e.entry
  report.fixed = b.edits.length
  report.fixedSkipped = b.skipped
  for (const p of profile?.fixedPatches || []) {
    if (countOccurrences(afterA, p.probe) === 0) report.misses.push('fixed:' + String(p.probe).slice(0, 40))
  }
  const rb = resolveOverlaps([...b.edits])
  const afterB = applyEdits(afterA, rb.edits).out

  // Проход C
  const c = collectEdits(afterB, profile?.linePatches || [], { mode: 'line', maxLine })
  for (const e of c.edits) e.entry = 3000 + e.entry
  report.line = c.edits.length
  report.lineSkipped = c.skipped
  for (const p of profile?.linePatches || []) {
    if (countOccurrences(afterB, p.probe) === 0) report.misses.push('line:' + String(p.probe).slice(0, 40))
  }
  const rc = resolveOverlaps(c.edits)

  const edits = [...ra.edits, ...rb.edits, ...rc.edits]
  const final = applyEdits(buf, edits).out

  // Поэлементный учёт. Три исхода:
  //   covered  — правка была применена
  //   consumed — якорный текст уже поглощён предыдущим проходом (нормальный результат многопроходной схемы, не ошибка)
  //   missed   — текст остался в итоговом результате, но не был изменён (ошибка подгонки длины / слишком длинная строка — это нужно сообщать)
  const edited = new Set(edits.map((e) => e.entry).filter((x) => x !== undefined))
  const buckets = { covered: 0, consumed: 0, missed: 0 }
  const missedDetail = []
  const classify = (kind, list, base) => {
    for (const [i, p] of (list || []).entries()) {
      if (edited.has(base + i)) { buckets.covered++; continue }
      if (countOccurrences(final, p.probe) === 0) { buckets.consumed++; continue }
      buckets.missed++
      missedDetail.push(kind + ':' + String(p.probe).slice(0, 44))
    }
  }
  classify('sentence', profile?.sentencePatches, 1000)
  classify('fixed', profile?.fixedPatches, 2000)
  classify('line', profile?.linePatches, 3000)
  if (profile?.blockReplacement) {
    if (report.block.ok) buckets.covered++
    else { buckets.missed++; missedDetail.push('block:' + report.block.why) }
  }
  report.buckets = buckets
  report.misses = missedDetail

  const accomplished = buckets.covered + buckets.consumed
  return { edits, report, total: totalEntries, accomplished, covered: buckets.covered, missed: buckets.missed }
}
