// The instructor's review of an AI debrief draft in the app, as kept in the session record
// (record.aiDebrief, version 6). DOM-free. The AI drafts, the findings decide, the instructor approves:
// every text of the draft is an item the instructor accepts, edits or deletes, and only accepted or
// edited items are ever used. Edited text is the instructor's own: it is not validated again, and it is
// marked as edited. What is stored is the draft, each decision, the model, the date, the cost and the
// validator's result; never the API key (validateAiDebrief allows only these fields).
import { findingsOf } from './findings.js';
import { EDIT_MAX } from './ai-review-schema.js';

export { ITEM_KINDS, ITEM_STATUS, EDIT_MAX, validateAiDebrief } from './ai-review-schema.js';
const LABEL = { summary: 'Summary', observation: 'Observation', strength: 'Strength', next_focus: 'Next focus' };
const ID = /\b[FECIS]\d+\b/g;

const usageOf = u => ({ input: u.input || 0, cacheWrite: u.cacheWrite || 0, cacheRead: u.cacheRead || 0, output: u.output || 0 });

/**
 * What a run of runDebrief leaves in the record: the draft as items to review (each pending), or, for a
 * run that gave no draft, why (validator errors, an API error or the idle reason) and no items.
 * @param r   runDebrief's result; errors: the instructor's wording of an API error, if there was one
 * @param o   { model, date (ISO) }
 */
export function reviewFromRun(r, { model, date, errors = null }) {
  const items = [];
  if (r.ok) {
    const d = r.debrief, add = (kind, k, x) => items.push({
      id: kind === 'summary' ? 'summary' : `${kind}-${k + 1}`, kind, text: x.text, original: x.text,
      ...(x.competency ? { competency: x.competency } : {}), evidence: x.evidence ? [...x.evidence] : [...new Set(x.text.match(ID) || [])], status: 'pending'
    });
    add('summary', 0, { text: d.summary });
    d.observations.forEach((x, k) => add('observation', k, x));
    d.strengths.forEach((x, k) => add('strength', k, x));
    d.next_focus.forEach((x, k) => add('next_focus', k, x));
  }
  return {
    model, date, ok: Boolean(r.ok),
    requests: r.turns || 0, answers: r.attempts || 0, retry: (r.attempts || 0) > 1,
    usage: usageOf(r.usage || {}), cost: Number((r.cost || 0).toFixed(4)),
    validator: { ok: Boolean(r.ok), errors: r.ok ? [] : [...(errors || r.errors || [])] },
    items, reviewedAt: null
  };
}

/**
 * The review after one decision on an item: accept, delete, or edit (with the new text). An edit that
 * leaves the draft's text as it was is an accept. reviewedAt is set when no item is pending any more.
 * Returns a new review; the old one is not changed.
 */
export function decide(review, id, action, { text = null, at = new Date().toISOString() } = {}) {
  const item = review.items.find(x => x.id === id);
  if (!item) throw new Error(`No item ${id} in this draft.`);
  let next;
  if (action === 'accept') next = { ...item, text: item.original, status: 'accepted' };
  else if (action === 'delete') next = { ...item, status: 'deleted' };
  else if (action === 'edit') {
    const t = String(text ?? '').trim().slice(0, EDIT_MAX);
    if (!t) throw new Error('An edited text cannot be empty: delete the item instead.');
    next = t === item.original ? { ...item, text: t, status: 'accepted' } : { ...item, text: t, status: 'edited', editedAt: at };
  } else if (action === 'undo') next = { ...item, text: item.original, status: 'pending' };
  else throw new Error(`Unknown decision ${action}.`);
  if (next.status !== 'edited') delete next.editedAt;
  const items = review.items.map(x => (x.id === id ? next : x));
  return { ...review, items, reviewedAt: items.some(x => x.status === 'pending') ? null : at };
}

/** How many items are in each state. */
export function reviewCounts(review) {
  const c = { pending: 0, accepted: 0, edited: 0, deleted: 0 };
  for (const x of (review && review.items) || []) c[x.status]++;
  return c;
}

/** The label of an item: "Observation 2", "Next focus 1", "Summary". */
export const itemLabel = item => (item.kind === 'summary' ? LABEL.summary : `${LABEL[item.kind]} ${item.id.split('-').pop()}`);

/** Where an evidence id points in the debrief: the list it is in (an STCA alert: the finding that rests on it). */
export function evidenceTarget(record, id) {
  const p = id[0];
  if (p === 'F') return { list: 'findings', id };
  if (p === 'E') return { list: 'timeline', id };
  if (p === 'C') return { list: 'clearances', id };
  if (p === 'I') return { list: 'injects', id };
  if (p === 'S') { const f = findingsOf(record).find(x => x.refs.includes(id)); return f ? { list: 'findings', id: f.id, via: id } : null; }
  return null;
}

/** The session time an evidence id stands for, in seconds, or null. */
export function evidenceTime(record, id) {
  const pick = (list, pre) => (id[0] === pre ? (record[list] || []).find(x => x.id === id) : null);
  const e = pick('timeline', 'E') || pick('clearances', 'C'); if (e) return e.t;
  const s = pick('alerts', 'S'); if (s) return s.t;
  const i = pick('injects', 'I'); if (i) return i.firedAt ?? null;
  if (id[0] === 'F') { const f = findingsOf(record).find(x => x.id === id); return f ? f.t : null; }
  return null;
}

/** The radar snapshot nearest the time of an evidence id, within withinS seconds, or null. */
export function nearestSnapshot(record, id, withinS = 300) {
  const t = evidenceTime(record, id), snaps = record.snapshots || [];
  if (t === null || !snaps.length) return null;
  const best = snaps.reduce((b, s) => (Math.abs(s.t - t) < Math.abs(b.t - t) ? s : b));
  return Math.abs(best.t - t) <= withinS ? best : null;
}
