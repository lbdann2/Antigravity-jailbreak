// Переякорение · Кандидат: новый якорь = строка со скелетом (не длиннее maxLine), repl генерируется по шаблону семейства под доступную длину
import { lineBounds } from '../../util/bytes.mjs'
import { locate } from './locate.mjs'
import { familyOf, buildRepl } from './intent.mjs'

export function candidateFor(buf, entry, { maxLine = 1400, covered = [] } = {}) {
  const loc = locate(buf, entry.probe)
  const lineAt = (pos) => {
    const [a, b] = lineBounds(buf, pos)
    return buf.subarray(a, b).toString('utf8')
  }
  const coveredHere = (text) => covered.some((p) => p && p !== entry.probe && text.includes(p.slice(0, 40)))

  let at
  if (loc.ok) at = loc.at
  else if (loc.why === 'ambiguous' && loc.positions?.length) {
    // Разрешение неоднозначности: при множественных совпадениях оставляем только те, чья строка ещё не занята другим якорем; должен остаться ровно один
    const free = loc.positions.filter((p) => !coveredHere(lineAt(p)))
    const uniq = [...new Set(free.map((p) => lineAt(p)))]
    if (uniq.length > 1) return { ok: false, why: 'ambiguous:' + uniq.length }
    if (uniq.length === 1) at = free.find((p) => lineAt(p) === uniq[0])
    else {
      // Все найденные строки уже заняты: если это фактически одна и та же строка, выдаём её же повторно (accept выполнит дедупликацию)
      const all = [...new Set(loc.positions.map((p) => lineAt(p)))]
      if (all.length !== 1) return { ok: false, why: 'ambiguous:' + all.length }
      at = loc.positions[0]
    }
  } else return { ok: false, why: loc.why }

  const [a, b] = lineBounds(buf, at)
  const lineText = buf.subarray(a, b).toString('utf8')
  if (!lineText.trim()) return { ok: false, why: 'empty-line' }

  // Новый якорь: от начала до конца строки с точкой совпадения (построчная семантика); если слишком длинная — берём только maxLine от точки совпадения
  const probe = lineText.length <= maxLine ? lineText : lineText.slice(0, maxLine)
  const room = Buffer.byteLength(probe, 'utf8')
  const family = familyOf(entry.repl)
  const repl = family ? buildRepl(family, room) : null
  if (!repl) return { ok: false, why: family ? 'no-room' : 'family-unknown', probe }

  return { ok: true, probe, repl, family, at: loc.at, lineSpan: b - a, oldProbe: entry.probe, oldRepl: entry.repl }
}
