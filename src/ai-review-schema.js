// The stored shape of an AI debrief review (record.aiDebrief, version 6; src/ai-review.js builds it).
// No imports, so src/records.js can check it. Only the fields below are allowed: an imported record that
// carries anything else, an API key for one, is refused.
export const ITEM_KINDS = ['summary', 'observation', 'strength', 'next_focus'];
export const ITEM_STATUS = ['pending', 'accepted', 'edited', 'deleted'];
/** Longest text an item may hold (the draft's own limits are lower; an edit is the instructor's words). */
export const EDIT_MAX = 4000;

const isStr = v => typeof v === 'string', isNum = v => typeof v === 'number' && Number.isFinite(v);
const KEYS = ['model', 'date', 'ok', 'requests', 'answers', 'retry', 'usage', 'cost', 'validator', 'items', 'reviewedAt'];
const ITEM_KEYS = ['id', 'kind', 'text', 'original', 'competency', 'evidence', 'status', 'history'];
const ACTIONS = ['accept', 'edit', 'delete', 'undo'];

/** Errors in a stored review (record.aiDebrief), [] if it is valid. Only the known fields are allowed. */
export function validateAiDebrief(x) {
  if (x === null) return [];
  if (!x || typeof x !== 'object' || Array.isArray(x)) return ['aiDebrief must be null or an object.'];
  const errors = [], extra = Object.keys(x).filter(k => !KEYS.includes(k));
  if (extra.length) errors.push(`aiDebrief: unknown field${extra.length > 1 ? 's' : ''} ${extra.join(', ')}.`);
  if (!isStr(x.model) || !isStr(x.date) || typeof x.ok !== 'boolean' || typeof x.retry !== 'boolean' || ![x.requests, x.answers, x.cost].every(isNum)) errors.push('aiDebrief needs model, date, ok, requests, answers, retry and cost.');
  if (!x.usage || typeof x.usage !== 'object' || !['input', 'cacheWrite', 'cacheRead', 'output'].every(k => isNum(x.usage[k])) || Object.keys(x.usage).length !== 4) errors.push('aiDebrief.usage must be { input, cacheWrite, cacheRead, output }.');
  if (!x.validator || typeof x.validator.ok !== 'boolean' || !Array.isArray(x.validator.errors) || !x.validator.errors.every(isStr) || Object.keys(x.validator).length !== 2) errors.push('aiDebrief.validator must be { ok, errors }.');
  if (!(x.reviewedAt === null || isStr(x.reviewedAt))) errors.push('aiDebrief.reviewedAt must be a date or null.');
  if (!Array.isArray(x.items)) errors.push('aiDebrief.items must be a list.');
  else x.items.forEach((it, k) => {
    const n = `aiDebrief item ${k + 1}`, bad = it && typeof it === 'object' ? Object.keys(it).filter(f => !ITEM_KEYS.includes(f)) : [];
    if (!it || typeof it !== 'object' || bad.length) { errors.push(`${n}: ${bad.length ? `unknown field ${bad.join(', ')}` : 'not an object'}.`); return; }
    if (!isStr(it.id) || !ITEM_KINDS.includes(it.kind) || !ITEM_STATUS.includes(it.status)) errors.push(`${n}: id, kind (${ITEM_KINDS.join(', ')}) and status (${ITEM_STATUS.join(', ')}) are needed.`);
    if (!isStr(it.text) || !isStr(it.original) || it.text.length > EDIT_MAX || it.original.length > EDIT_MAX) errors.push(`${n}: text and original must be text (at most ${EDIT_MAX} characters edited).`);
    if (!Array.isArray(it.evidence) || !it.evidence.every(e => isStr(e) && /^[FECIS]\d+$/.test(e))) errors.push(`${n}: evidence must be a list of record ids.`);
    if (it.history !== undefined && (!Array.isArray(it.history) || !it.history.every(h => h && typeof h === 'object' && isStr(h.at) && ACTIONS.includes(h.action) && (h.action === 'edit' ? isStr(h.text) && h.text.length <= EDIT_MAX && Object.keys(h).length === 3 : Object.keys(h).length === 2)))) errors.push(`${n}: history must be a list of { at, action (${ACTIONS.join(', ')}), text for an edit }.`);
    if (it.status === 'edited' && !(it.history || []).some(h => h.action === 'edit')) errors.push(`${n}: an edited item needs its edit in the history.`);
  });
  return errors;
}
