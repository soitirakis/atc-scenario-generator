// The instructor's review of an AI debrief draft in the app, as kept in the session record
// (record.aiDebrief, version 6). DOM-free. The AI drafts, the findings decide, the instructor approves:
// every text of the draft is an item the instructor accepts, edits or deletes, and only accepted or
// edited items are ever used. Edited text is the instructor's own: it is not validated again, and it is
// marked as edited. What is stored is the draft, each decision, the model, the date, the cost and the
// validator's result; never the API key (validateAiDebrief allows only these fields).
import { findingsOf } from './findings.js';
import { instructorNotes } from './regrade.js';
import { EDIT_MAX, upgradeReview } from './ai-review-schema.js';

export { ITEM_KINDS, ITEM_STATUS, EDIT_MAX, validateAiDebrief, upgradeReview, validatePreviousDrafts } from './ai-review-schema.js';
const LABEL = { summary: 'Summary', observation: 'Observation', strength: 'Strength', next_focus: 'Next focus', scenario: 'Scenario description', instructor_notes: 'Instructor notes', expected_actions: 'Expected trainee actions' };
/** The sections of an exercise brief's narrative, in order: one item each. */
export const BRIEF_KINDS = ['scenario', 'instructor_notes', 'expected_actions'];
const ID = /\b[FECIS]\d+\b/g;

const usageOf = u => ({ input: u.input || 0, cacheWrite: u.cacheWrite || 0, cacheRead: u.cacheRead || 0, output: u.output || 0 });

/**
 * What a run of runDebrief leaves in the record: the draft as items to review (each pending), or, for a
 * run that gave no draft, why (validator errors, an API error or the idle reason) and no items.
 * @param r   runDebrief's result; errors: the instructor's wording of an API error, if there was one
 * @param o   { model, date (ISO) }
 */
export function reviewFromRun(r, { model, date, errors = null, basis = null }) {
  const items = [];
  if (r.ok && BRIEF_KINDS.every(k => r.debrief[k])) {
    // an exercise brief's narrative (runBriefDraft): one item per section, id = the section
    for (const k of BRIEF_KINDS) { const x = r.debrief[k]; items.push({ id: k, kind: k, text: x.text, original: x.text, evidence: [...x.evidence], status: 'pending', history: [] }); }
  } else if (r.ok) {
    const d = r.debrief, add = (kind, k, x) => items.push({
      id: kind === 'summary' ? 'summary' : `${kind}-${k + 1}`, kind, text: x.text, original: x.text,
      ...(x.competency ? { competency: x.competency } : {}), evidence: x.evidence ? [...x.evidence] : [...new Set(x.text.match(ID) || [])], status: 'pending', history: []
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
    items, reviewedAt: null, ...(basis ? { basis } : {})
  };
}

/**
 * The review after one decision on an item: accept, delete, edit (with the new text) or undo (back to
 * the draft's text, pending). Every decision is kept in the item's history with its time, an edit with
 * its text, so the AI's original, each saved version and each undo can be shown later. An edit that
 * gives the draft's text back is an accept; one that changes nothing is not recorded. reviewedAt is set
 * when no item is pending any more. Returns a new review; the old one is not changed.
 */
export function decide(review, id, action, { text = null, at = new Date().toISOString() } = {}) {
  const item = review.items.find(x => x.id === id);
  if (!item) throw new Error(`No item ${id} in this draft.`);
  const history = item.history || [];
  let next;
  if (action === 'accept') next = { ...item, text: item.original, status: 'accepted', history: [...history, { at, action }] };
  else if (action === 'delete') next = { ...item, status: 'deleted', history: [...history, { at, action }] };
  else if (action === 'undo') next = { ...item, text: item.original, status: 'pending', history: [...history, { at, action }] };
  else if (action === 'edit') {
    const t = String(text ?? '').trim().slice(0, EDIT_MAX);
    if (!t) throw new Error('An edited text cannot be empty: delete the item instead.');
    if (t === item.text && item.status !== 'pending') return review;
    next = t === item.original && item.status === 'pending' ? { ...item, status: 'accepted', history: [...history, { at, action: 'accept' }] }
      : { ...item, text: t, status: t === item.original ? 'accepted' : 'edited', history: [...history, { at, action, text: t }] };
  } else throw new Error(`Unknown decision ${action}.`);
  const items = review.items.map(x => (x.id === id ? next : x));
  return { ...review, items, reviewedAt: items.some(x => x.status === 'pending') ? null : at };
}

/** How many items are in each state. */
export function reviewCounts(review) {
  const c = { pending: 0, accepted: 0, edited: 0, deleted: 0 };
  for (const x of (review && review.items) || []) c[x.status]++;
  return c;
}

/** How many times an item was edited and saved (undone edits count: they were made). */
export const editsOf = item => (item.history || []).filter(h => h.action === 'edit').length;

/**
 * The review in numbers: items, each state, edits in all and the items edited, and whether it is
 * finished (nothing pending). acceptedAsWritten: accepted with the AI's text.
 */
export function reviewStats(review) {
  const r = upgradeReview(review), c = reviewCounts(r), items = (r && r.items) || [];
  const edits = items.reduce((s, x) => s + editsOf(x), 0), editedItems = items.filter(x => editsOf(x) > 0).length;
  // a draft made before the edit history: each edited item counts its one known edit
  return { items: items.length, ...c, acceptedAsWritten: c.accepted, edits, editedItems, finished: items.length > 0 && c.pending === 0, historyRecorded: !r || r.historyRecorded !== false };
}

/** The counter at the top of the review: "8 items: 5 accepted, 2 edited, 1 deleted, 0 pending · 3 edits on 2 items". */
export function reviewLine(review) {
  const s = reviewStats(review), n = (k, w) => `${k} ${w}${k === 1 ? '' : 's'}`;
  const edits = s.historyRecorded ? `${n(s.edits, 'edit')} on ${n(s.editedItems, 'item')}` : `edit history not recorded for this draft (${n(s.edits, 'edit')} counted, one per edited item)`;
  return `${n(s.items, 'item')}: ${s.accepted} accepted, ${s.edited} edited, ${s.deleted} deleted, ${s.pending} pending · ${edits}`;
}

/**
 * The words that changed from a to b: [{ op: 'same' | 'del' | 'ins', text }], by the longest common
 * sequence of words (spaces kept with the word before them), for the item's history view.
 */
export function wordDiff(a, b) {
  const split = s => String(s).match(/\S+\s*|\s+/g) || [];
  const x = split(a), y = split(b), key = w => w.trim();
  const L = Array.from({ length: x.length + 1 }, () => new Uint16Array(y.length + 1));
  for (let i = x.length - 1; i >= 0; i--) for (let j = y.length - 1; j >= 0; j--) L[i][j] = key(x[i]) === key(y[j]) ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
  const out = [], push = (op, text) => { const last = out[out.length - 1]; if (last && last.op === op) last.text += text; else out.push({ op, text }); };
  let i = 0, j = 0;
  while (i < x.length && j < y.length) {
    if (key(x[i]) === key(y[j])) { push('same', y[j]); i++; j++; }
    else if (L[i + 1][j] >= L[i][j + 1]) push('del', x[i++]);
    else push('ins', y[j++]);
  }
  while (i < x.length) push('del', x[i++]);
  while (j < y.length) push('ins', y[j++]);
  return out;
}

/**
 * The system's note above a draft of a record graded by an older engine (gradingNote, src/regrade.js):
 * shown once by the app, never in the AI's items. null for a record graded by the current engine.
 */
export function regradeBanner(g) {
  if (!g || (!g.regraded.length && !g.olderEngine.length)) return null;
  return { title: 'Saved by an older version: findings re-graded with current rules.', lines: instructorNotes(g) };
}

/** The record ids in a text (F, E, C, I, S and a number), in order, each once. */
export const idsIn = text => [...new Set(String(text).match(/\b[FECIS]\d+\b/g) || [])];

/** The heading under which approved AI text appears, in the PDF and the trainee's debrief. */
export const APPROVED_HEADING = 'AI-drafted, approved by instructor';

/**
 * The PDF's line on the review: "AI draft: 8 items, 5 accepted as written, 2 edited (3 edits), 1 deleted",
 * with "; 1 pending, left out" while items are still pending. The edits are every edit saved in the
 * review, undone ones included: the same count as the app's counter (reviewStats). For a draft made
 * before the edit history they are counted one per edited item, and it says so.
 */
export function approvalLine(review) {
  const r = upgradeReview(review), s = reviewStats(r), z = s.edits;
  const ed = `${s.edited} edited (${z} edit${z === 1 ? '' : 's'}${s.historyRecorded ? '' : ' counted; edit history not recorded'})`;
  return `AI draft: ${s.items} item${s.items === 1 ? '' : 's'}, ${s.accepted} accepted as written, ${ed}, ${s.deleted} deleted${s.pending ? `; ${s.pending} pending, left out` : ''}`;
}

/**
 * What of a review may be used outside it: the accepted and edited items only (an edited one marked),
 * with the model, the date and the approval line; never a pending or deleted item, an original text or
 * the history. null when there is no draft. pending: how many items were left out as still pending.
 */
export function approvedOf(review) {
  if (!review || !review.ok) return null;
  const r = upgradeReview(review);
  const items = r.items.filter(x => x.status === 'accepted' || x.status === 'edited').map(x => ({
    label: itemLabel(x), kind: x.kind, text: x.text, edited: x.status === 'edited', ...(x.competency ? { competency: x.competency } : {})
  }));
  return { heading: APPROVED_HEADING, model: r.model, date: r.date, line: approvalLine(r), pending: reviewCounts(r).pending, items };
}

/** For the trainee window: the approved text only once the review is finished (nothing pending), else null. */
export function approvedForTrainee(review) {
  const a = approvedOf(review);
  return a && a.pending === 0 && a.items.length ? { heading: a.heading, model: a.model, date: a.date, items: a.items.map(({ label, text, edited }) => ({ label, text, edited })) } : null;
}

/** The label of an item: "Observation 2", "Next focus 1", "Summary". */
export const itemLabel = item => (item.kind === 'summary' || BRIEF_KINDS.includes(item.kind) ? LABEL[item.kind] : `${LABEL[item.kind]} ${item.id.split('-').pop()}`);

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

/** The aircraft an evidence id concerns: a finding's, an alert's pair, a clearance's, an inject's target, the callsigns of an event. */
export function aircraftOf(record, id) {
  const cs = /\b[A-Z]{3}\d{1,4}[A-Z]{0,2}\b/g, find = list => (record[list] || []).find(x => x.id === id);
  if (id[0] === 'F') { const f = findingsOf(record).find(x => x.id === id); return f ? [...f.aircraft] : []; }
  if (id[0] === 'S') { const a = find('alerts'); return a ? [a.a, a.b] : []; }
  if (id[0] === 'C') { const c = find('clearances'); return c ? [c.cs] : []; }
  if (id[0] === 'I') { const i = find('injects'); return i && i.target ? String(i.target).split(' / ').filter(Boolean) : []; }
  if (id[0] === 'E') { const e = find('timeline'); return e ? [...new Set(e.text.match(cs) || [])] : []; }
  return [];
}

/** How far a snapshot may be from the clicked item and still be shown as that moment (s). */
export const SNAPSHOT_SAME_MOMENT_S = 30;

/**
 * The radar picture for an evidence id: { at (the item's time), snap, dt (snapshot time minus at),
 * sameMoment (within SNAPSHOT_SAME_MOMENT_S), aircraft } or null when the id has no time. snap is the
 * nearest one within withinS seconds, or null.
 */
export function snapshotFor(record, id, withinS = 300) {
  const at = evidenceTime(record, id);
  if (at === null) return null;
  const snap = nearestSnapshot(record, id, withinS);
  return { at, snap, dt: snap ? snap.t - at : null, sameMoment: Boolean(snap) && Math.abs(snap.t - at) <= SNAPSHOT_SAME_MOMENT_S, aircraft: aircraftOf(record, id) };
}

/** The radar snapshot nearest the time of an evidence id, within withinS seconds, or null. */
export function nearestSnapshot(record, id, withinS = 300) {
  const t = evidenceTime(record, id), snaps = record.snapshots || [];
  if (t === null || !snaps.length) return null;
  const best = snaps.reduce((b, s) => (Math.abs(s.t - t) < Math.abs(b.t - t) ? s : b));
  return Math.abs(best.t - t) <= withinS ? best : null;
}
