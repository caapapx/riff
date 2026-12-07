import { decide } from './policy.mts'
import { type Fields, type Value, compareText, fields, flag, get, identifiers, integer, isObject, label } from './wire.mts'

export function weigh(raw: Value, policy: Value): Fields {
  const input = fields(raw, ['request', 'criteria', 'conflict'], ['request', 'criteria'])
  if (!isObject(input.request) || !Array.isArray(input.criteria) || !input.criteria.length || input.criteria.length > 16) {
    throw Error('weigh needs a candidate request and 1–16 criteria')
  }
  const conflict = flag(get(input, 'conflict', false))
  const rows = input.criteria.map(value => {
    const row = fields(value, ['id', 'weight', 'previous_weight', 'evidence', 'required', 'previous_required'], ['id', 'weight', 'evidence'])
    const weight = integer(row.weight, 0, 100)
    const required = flag(get(row, 'required', false))
    const previousWeight = Object.hasOwn(row, 'previous_weight') ? integer(row.previous_weight, 0, 100) : null
    const previousRequired = flag(get(row, 'previous_required', false))
    const evidence = identifiers(row.evidence)
    return { id: label(row.id), weight, required, previousWeight, previousRequired, evidence }
  })
  if (new Set(rows.map(row => row.id)).size !== rows.length) throw Error('duplicate criteria')
  const gaps = rows.filter(row => (row.required || row.weight > 0) && !row.evidence.length)
    .sort((a, b) => Number(b.required) - Number(a.required) || b.weight - a.weight || compareText(a.id, b.id))
  const fresh = gaps.filter(row => row.previousWeight === null ||
    row.previousWeight === 0 && row.weight > 0 && !row.previousRequired || row.required && !row.previousRequired)
  const request: Fields = { ...input.request, activity: 'assess', conflict }
  if (!conflict && !Object.hasOwn(request, 'manual_roles') && fresh.length === 1) request.manual_roles = ['verify']
  const route = decide(request, policy)
  return { schema: 'rsi-weigh/v1', reused_evidence: rows.filter(row => row.evidence.length).map(row => row.id),
    gaps: gaps.map(row => row.id), new_evidence_questions: fresh.map(row => row.id),
    requested_roles: fresh.length ? route.requested_roles : [], seats: fresh.length ? route.seats : [],
    reasons: fresh.length ? route.reasons : [], execution_authorized: false }
}
