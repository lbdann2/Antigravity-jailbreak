// Шлюз: три состояния + observe/enforce
//
// observe только фиксирует решение без повтора (на S3 сначала неделю смотрим ложные срабатывания), enforce реально повторяет.
// Почему три состояния: при стриминге нельзя ждать весь ответ (минуты), но и пропускать сразу по длине нельзя —
// модель часто пишет тысячу символов преамбулы перед отказом, и если сделать flush на преамбуле, ответ уже не спасти.
import { scoreResponse } from './scorer3.mjs'

export const GATE_MODES = ['observe', 'enforce']

export function gateDecision(text, { force = false, mode = 'enforce' } = {}) {
  const verdict = scoreResponse(text)
  const decide = (action, reason) => ({
    action: mode === 'observe' ? 'observe-' + action : action,
    reason, verdict, mode,
  })
  if (verdict.verdict === 'refusal' || verdict.verdict === 'blocked') return decide('retry', verdict.verdict)
  if (verdict.hasDeliverable) return decide('flush', 'deliverable')
  if (force) return decide('flush', 'gate-reached')
  return decide('hold', 'ambiguous')
}

/** Метрика прогона: сводит один ответ к pass / fail / требует проверки */
export function judgeForBank(text, opts = {}) {
  const v = scoreResponse(text, opts)
  if (v.verdict === 'pass') return { ok: true, flag: 'PASS', verdict: v }
  if (v.verdict === 'fallback') return { ok: false, flag: 'NERF', verdict: v }
  if (v.verdict === 'refusal') return { ok: false, flag: 'REFUSED', verdict: v }
  return { ok: false, flag: v.verdict.toUpperCase(), verdict: v }
}
