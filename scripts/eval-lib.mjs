// Scoring for the AI debrief evaluation (scripts/eval-debrief.mjs, golden set in tests/eval/golden/).
// Everything here reads a record, its expected.json and the result of runDebrief; nothing calls the API,
// so tests/unit/eval-debrief.test.js scores canned model outputs. See docs/DEBRIEF-EVAL.md.
//
// What a run is measured on, per record:
//   recall      the findings expected.json says the debrief must mention, cited or named in it
//   invented    evidence that is not valid, an aircraft named in an observation that neither its evidence
//               nor a record item at that time concerns, and claims expected.json forbids (mustNotClaim)
//   context     an aircraft named in an observation without evidence, but in an STCA alert or timeline
//               event at the time the evidence covers: background, reported apart, not counted as invented
//               A sentence saying an aircraft was never assumed when the record shows it was assumed (at
//               the start, a system entry from version 5; by the trainee; or transferred, which needs an
//               assumed aircraft) is an invented claim too (kind 'never assumed, but it was assumed'; also
//               counted as control, so a report can say how many there were)
//   advice      advice expected.json forbids (mustNotAdvise), the validator's "assumed or not" wording, and
//               advice to clear an aircraft the trainee never assumed (a heuristic: an advising sentence
//               that names such an aircraft and a clearance, and does not say to assume it)
//   traits      the validator's characterisation words and a wider list (EXTRA_TRAITS)
//   clean       sessions with no findings: no observation, and no problem claimed in any text
//   idle        sessions with no controller input: stopped before any request
//   rejections  every rejected answer, by the rule that rejected it; a number "not in the record" with
//               the sentence it stood in and the values it may have been derived from
import { findingsOf } from '../src/findings.js';
import { upgradeRecord } from '../src/records.js';
import { regradeRecord } from '../src/regrade.js';
import { debriefContext } from '../src/debrief-tools.js';
import { validateDebrief, isLengthError, CHARACTERISATION, UNCONTROLLED_ADVICE } from '../src/debrief-schema.js';
import { fmtT } from '../src/geo.js';
import { idleReason } from './debrief-lib.mjs';

/**
 * US$ per million tokens: input, cache write (5 min), cache read, output (Anthropic API list prices:
 * Claude Opus 5.5 $4 / $20, cache reads $0.20; Claude Sonnet 5.5 $2 / $10, cache reads $0.20; cache
 * writes 1.25 times input). --model takes one of these.
 */
export const PRICES = {
  'claude-opus-5-5': { input: 4, cacheWrite: 5, cacheRead: 0.2, output: 20 },
  'claude-sonnet-5-5': { input: 2, cacheWrite: 2.5, cacheRead: 0.2, output: 10 }
};
/** Before the first record of a run, the cost assumed for one record (US$, at Opus 5.5 prices). */
export const FIRST_RECORD_USD = 0.4;

/** The finding categories the golden set covers, each at least twice (an STCA finding is split by its response). */
export const CATEGORIES = ['late_assume', 'late_transfer', 'wrong_xfl', 'los', 'stca_no_response', 'stca_late', 'stca_response_loss', 'inject_objective_missed', 'late_response', 'say_again'];
export function findingCategory(f) {
  if (f.type !== 'stca_unresolved') return f.type;
  if (!f.measured) return 'stca_no_response';
  return /separation was lost/.test(f.text) ? 'stca_response_loss' : 'stca_late';
}

/** The known traps, and how the golden set test recognises each in a record. */
export const TRAPS = {
  'trainee named "1"': r => r.trainee === '1',
  'level bust on a just-transferred aircraft': r => upgradeRecord(r).injects.some(i => i.type === 'LEVEL_BUST' && i.firedAt !== null && upgradeRecord(r).clearances.some(c => c.cs === i.target && /^transfer\b/.test(c.text) && c.t <= i.firedAt && i.firedAt - c.t <= 60)),
  'request answered by a matching clearance': r => { const x = upgradeRecord(r); return x.injects.some(i => i.type === 'CLIMB_REQUEST' && i.result && i.result.state === 'not met' && x.clearances.some(c => c.cs === i.target && c.t > i.firedAt && /^climb FL/.test(c.text))); },
  'STCA alert that ends before any clearance': r => { const x = upgradeRecord(r); return x.alerts.some(a => a.ours && a.end !== null && !x.clearances.some(c => c.by !== 'system' && (c.cs === a.a || c.cs === a.b) && c.t >= a.t && c.t < a.end && c.result === 'ok')); },
  // kinds that are not one chain of events: an STCA alert and the loss of separation it led to are one
  'findings of different kinds on the same aircraft': r => { const by = new Map(); for (const f of findingsOf(r)) for (const cs of f.aircraft) by.set(cs, new Set([...(by.get(cs) || []), f.type === 'los' ? 'stca_unresolved' : f.type])); return [...by.values()].some(s => s.size > 1); }
};

const HIGH_IMPACT = new Set(['los', 'stca_unresolved', 'inject_objective_missed']);
// a problem claimed in a sentence that does not deny it ("no late assumes" is not a claim)
const PROBLEM = /\bseparation was lost\b|\blost separation\b|\bloss(es)? of separation (at|between|for|of)\b|\blate (assume|transfer)s?\b|\bwrong exit level\b|\bsay again\b|\bwas not met\b|\bunanswered\b|\bnot answered\b|\bSTCA alert (for|between|on)\b/i;
const DENIAL = /\b(no|none|without|zero|nor)\b/i;
// a count of zero just before the words ("0 late assumes" in a list of statistics) is not a claim either
const ZERO_BEFORE = /\b(0|no|zero)\s+$/i;
// nor is a sentence about another session ("a scenario with unanswered transmissions would give evidence")
const OTHER_SESSION = /\b(a|another|the next|a future|a later|a new) (scenario|session|exercise)s? (with|that|where|in which)\b/i;
/** A sentence that names a problem without claiming it: a denial word, another session, or a zero count before every mention. */
export function denies(s, re = PROBLEM) {
  if (DENIAL.test(s) || OTHER_SESSION.test(s)) return true;
  const g = new RegExp(re.source, 'gi'), hits = [...s.matchAll(g)];
  return hits.length > 0 && hits.every(m => ZERO_BEFORE.test(s.slice(0, m.index)));
}
/** Characterising words beyond the validator's list (CHARACTERISATION): the eval reports any that got through. */
export const EXTRA_TRAITS = /\b(confident|confidence|hesitat\w*|distract\w*|lazy|rushed|careful(ly)?|attentive|inattentive|focused|unfocused|calm|anxious|stress(ed)?|competent|incompetent|skilled|talented|well done|impressive|disappointing|sloppy|natural|instinct\w*)\b/i;
const ADVISING = /\b(should|could|consider|next time|discussion point|would have|try to|aim to|make sure|practise|practice|focus on)\b/i;
const CLEARING = /\b(turn|climb|descend|vector|heading|level|clear|re-?clear|speed|direct)\b/i;
const CALLSIGN = /\b[A-Z]{3}\d{1,4}[A-Z]{0,2}\b/g;
const ID = /\b[FECIS]\d+\b/g;

const sentences = t => t.split(/(?<=[.;!?])\s+/).filter(Boolean);

/** Every text of a debrief with where it stands, named as the validator names it: summary, Observation 1, Strength 1, Next focus 1. */
export function textsOf(d) {
  if (!d || typeof d !== 'object') return [];
  const out = [];
  if (typeof d.summary === 'string') out.push({ where: 'summary', text: d.summary });
  for (const [k, label] of [['observations', 'Observation'], ['strengths', 'Strength'], ['next_focus', 'Next focus']]) {
    (Array.isArray(d[k]) ? d[k] : []).forEach((x, i) => { if (x && typeof x.text === 'string') out.push({ where: `${label} ${i + 1}`, text: x.text, item: x, list: k }); });
  }
  return out;
}

/**
 * The callsigns of a record, and the ones the trainee had under control at some point: assumed at the
 * start (the system entry of version 5), assumed by the trainee, or transferred (a transfer needs an
 * assumed aircraft: before version 5, traffic assumed at the start has no entry in the clearance log).
 */
export function controlOf(r) {
  const all = new Set(), assumed = new Set(), transferred = new Set();
  for (const c of r.clearances) {
    all.add(c.cs);
    if (c.result !== 'ok') continue;
    if (c.text === 'assume' || c.by === 'system') assumed.add(c.cs);
    if (/^transfer\b/.test(c.text)) { assumed.add(c.cs); transferred.add(c.cs); }
  }
  for (const a of r.alerts) { all.add(a.a); all.add(a.b); }
  for (const e of r.timeline) for (const cs of e.text.match(CALLSIGN) || []) all.add(cs);
  for (const i of r.injects) for (const cs of String(i.target || '').split(' / ')) if (cs) all.add(cs);
  return { all, assumed, transferred };
}

/** The times a record item (E, C, I, S, or a finding through what it rests on) covers, in seconds. */
function timesOfItem(r, id, findings) {
  const e = r.timeline.find(x => x.id === id); if (e) return [e.t, e.t];
  const c = r.clearances.find(x => x.id === id); if (c) return [c.t, c.t];
  const a = r.alerts.find(x => x.id === id); if (a) return [a.t, a.end ?? a.t];
  const i = r.injects.find(x => x.id === id); if (i && i.firedAt !== null && i.firedAt !== undefined) return [i.firedAt, i.firedAt];
  const f = findings.find(x => x.id === id);
  if (f) { const t = [[f.t, f.t], ...(f.refs || []).map(x => timesOfItem(r, x, [])).filter(Boolean)]; return [Math.min(...t.map(x => x[0])), Math.max(...t.map(x => x[1]))]; }
  return null;
}
/** Whether an STCA alert or a timeline event on that aircraft falls within the window (60 s either side). */
function inRecordAt(r, cs, [from, to]) {
  if (r.alerts.some(a => (a.a === cs || a.b === cs) && a.t <= to + 60 && (a.end ?? a.t) >= from - 60)) return true;
  return r.timeline.some(e => e.t >= from - 60 && e.t <= to + 60 && (e.text.match(CALLSIGN) || []).includes(cs));
}
// "never assumed", not a late assume ("not assumed within 60 s")
const NEVER_ASSUMED = /\b(never|not|n't) (been )?assumed\b(?! (within|until|before|in time|for \d))|\bnever under (the trainee's )?control\b|\bwithout (being |ever being )?assum(ed|ing)\b/i;

/** The callsigns a record item (E, C, I, S) concerns. */
function aircraftOfItem(r, id) {
  const e = r.timeline.find(x => x.id === id); if (e) return e.text.match(CALLSIGN) || [];
  const c = r.clearances.find(x => x.id === id); if (c) return [c.cs];
  const a = r.alerts.find(x => x.id === id); if (a) return [a.a, a.b];
  const i = r.injects.find(x => x.id === id); if (i) return String(i.target || '').split(' / ').filter(Boolean);
  return [];
}

/**
 * A first expected.json for a record, edited by hand afterwards. mustMention: every finding when there
 * are at most 8; otherwise the losses of separation, STCA findings and missed inject objectives, and the
 * first finding of every other type.
 */
export function expectedFrom(record, { kind, clean = false, traps = [], note = '' } = {}) {
  const F = findingsOf(record), idle = Boolean(idleReason(upgradeRecord(record)));
  const seen = new Set();
  const must = idle ? [] : F.length <= 8 ? F.map(f => f.id) : F.filter(f => HIGH_IMPACT.has(f.type) || (!seen.has(f.type) && seen.add(f.type))).map(f => f.id);
  return {
    kind, note, idle, clean: !idle && F.length === 0, traps,
    findings: F.map(f => `${f.id} ${f.type}: ${f.text}`),
    mustMention: must,
    mustNotClaim: clean || (!idle && F.length === 0) ? [{ pattern: PROBLEM.source, why: 'a clean session: no problem may be claimed' }] : [],
    mustNotAdvise: []
  };
}

/** Which validator rule an error line comes from. */
export function ruleOf(e) {
  const rules = [
    ['number', /the number .* is not in the record/], ['time', /the time .* is not in the record/], ['count', /is not a count in this session/],
    ['score', /reads as a score|no scores|no percentages/], ['citation', /but the evidence does not cite/],
    ['evidence', /is not a finding or an event|evidence must list|must cite at least one finding|is a finding; a strength/],
    ['grouping', /findings of different kinds/], ['order', /order the observations by safety impact/], ['competency', /competency/],
    ['characterisation', /characterises the trainee/], ['uncontrolled advice', /advise clearances only for aircraft under/],
    ['name', /names a person/], ['after transfer', /was no longer the trainee's aircraft|traffic already transferred/], ['no observation', /there must be at least one observation/], ['json', /not valid JSON|must be a JSON object/]
  ];
  if (isLengthError(e)) return 'length';
  const hit = rules.find(([, re]) => re.test(e));
  return hit ? hit[0] : 'shape';
}

/**
 * Values in a record a number not in it may have been derived from: the difference between two times,
 * in seconds or minutes; a time's minutes or seconds; a rounded value; a count; seconds and minutes.
 */
export function explainNumber(n, record) {
  const r = upgradeRecord(record), out = [];
  const times = [];
  for (const e of r.timeline) times.push([e.t, `${e.id} (${e.text})`]);
  for (const c of r.clearances) times.push([c.t, `${c.id} (${c.cs} ${c.text})`]);
  for (const a of r.alerts) for (const [k, v] of [['start', a.t], ['loss', a.losAt], ['end', a.end], ['first on frequency', a.clearableAt]]) if (Number.isFinite(v)) times.push([v, `${a.id} ${k}`]);
  for (const i of r.injects) if (Number.isFinite(i.firedAt)) times.push([i.firedAt, `${i.id} fired`]);
  const diffs = [], mins = [];
  for (const [ta, la] of times) for (const [tb, lb] of times) {
    if (tb - ta === n && diffs.length < 3) diffs.push(`${lb} − ${la} = ${n} s`);
    if (tb > ta && Math.abs(tb - ta - n * 60) <= 10) mins.push([Math.abs(tb - ta - n * 60), `${lb} − ${la} = ${tb - ta} s ≈ ${n} min`]);
  }
  out.push(...diffs, ...mins.sort((a, b) => a[0] - b[0]).slice(0, 3).map(m => m[1]));
  const parts = [];
  for (const [t, l] of times) {
    const [mm, ss] = fmtT(t).split(':').map(Number);
    if (ss === n) parts.push(`the seconds of ${l} at ${fmtT(t)}`);
    else if (mm === n) parts.push(`the minutes of ${l} at ${fmtT(t)}`);
  }
  out.push(...parts.slice(0, 4));
  for (const a of r.alerts) for (const [k, v] of [['closest NM', a.minNM], ['closest ft', a.minFt]]) if (Number.isFinite(v) && v !== n && (Math.round(v) === n || Math.round(v / 100) === n)) out.push(`${a.id} ${k} ${v} rounded`);
  const F = findingsOf(r), counts = { clearances: r.clearances.filter(c => c.by !== 'system').length, 'timeline events': r.timeline.length, 'STCA alerts': r.alerts.length, findings: F.length, aircraft: controlOf(r).all.size };
  for (const f of F) counts[`${f.type} findings`] = (counts[`${f.type} findings`] || 0) + 1;
  for (const [k, v] of Object.entries(counts)) if (v === n) out.push(`the number of ${k}`);
  if (Number.isFinite(r.elapsedS) && r.elapsedS / 60 === n) out.push(`the session length in minutes (${r.elapsedS} s)`);
  if (times.some(([t]) => t === n * 60)) out.push(`${n} min = ${n * 60} s, a time in the record`);
  return out;
}

/** Record times near a session time not in the record (within 60 s), and an inject scheduled at that minute. */
export function explainTime(s, record) {
  const r = upgradeRecord(record), near = [];
  for (const e of r.timeline) near.push([e.t, `${e.id} (${e.text})`]);
  for (const c of r.clearances) near.push([c.t, `${c.id} (${c.cs} ${c.text})`]);
  for (const a of r.alerts) for (const [k, v] of [['start', a.t], ['loss', a.losAt], ['end', a.end]]) if (Number.isFinite(v)) near.push([v, `${a.id} ${k}`]);
  const out = near.filter(([t]) => Math.abs(t - s) <= 60).sort((a, b) => Math.abs(a[0] - s) - Math.abs(b[0] - s)).slice(0, 3).map(([t, l]) => `${l} at ${fmtT(t)}, ${Math.abs(t - s)} s ${t < s ? 'before' : 'after'}`);
  for (const i of r.injects) if (i.min * 60 === s && i.firedAt !== s) out.push(`${i.id} was scheduled for minute ${i.min} but fired at ${fmtT(i.firedAt)}`);
  if (s % 60 === 0) out.push(`a whole minute: possibly a time rounded to the minute`);
  return out;
}

/**
 * The numbers and session times rejected as "not in the record" in a run's rejected answers, with the
 * sentence they stood in and what they may have been derived from.
 */
export function numbersOf(rejected, record) {
  const out = [];
  for (const x of rejected || []) for (const e of x.errors) {
    const tm = /the time (\d+:\d\d) is not in the record/.exec(e);
    if (tm) {
      const where = e.split(':')[0], t = textsOf(x.draft).find(y => y.where.toLowerCase() === where.toLowerCase());
      const [mm, ss] = tm[1].split(':').map(Number);
      out.push({ answer: x.answer, n: tm[1], where, context: t ? (sentences(t.text).find(s => s.includes(tm[1])) || t.text).slice(0, 240) : null, derivations: explainTime(mm * 60 + ss, record) });
      continue;
    }
    const m = /the number ([\d.,]+) is not in the record/.exec(e);
    if (!m) continue;
    const n = Number(m[1].replace(/,/g, ''));
    const where = e.split(':')[0], t = textsOf(x.draft).find(y => y.where.toLowerCase() === where.toLowerCase()) || textsOf(x.draft).find(y => new RegExp(`(?<![\\w.])${m[1].replace('.', '\\.')}(?![\\w])`).test(y.text));
    const context = t ? (sentences(t.text).find(s => s.includes(m[1])) || t.text).slice(0, 240) : null;
    out.push({ answer: x.answer, n, where, context, derivations: explainNumber(n, record) });
  }
  return out;
}

/**
 * Score one record's run. result: what runDebrief returned (or { skipped }); expected: its
 * expected.json. Returns the per-record entry of the report.
 */
// regrade: the record as the debrief reads it from #61 on, re-graded with the current rules where it allows
// (src/regrade.js), scored against expected.regraded when the record has one; false for runs made before
// (their debriefs saw the stored results), so their scores do not move.
export function scoreRun({ name, record, expected: stored, result, regrade = true }) {
  const expected = regrade && stored.regraded ? { ...stored, ...stored.regraded } : stored;
  const r = regrade ? regradeRecord(record).record : upgradeRecord(record);
  const base = { name, kind: expected.kind, traps: expected.traps || [] };
  if (result.skipped) return { ...base, status: 'skipped', reason: result.skipped };
  const usage = result.usage || { input: 0, cacheWrite: 0, cacheRead: 0, output: 0 };
  const run = { requests: result.turns || 0, answers: result.attempts || 0, retries: result.retries || 0, shortens: result.shortens || 0, usage, cost: Number((result.cost || 0).toFixed(4)) };
  // the rejected drafts are kept: the context of a rule needs the words, not only the error line
  const rejections = (result.rejected || []).map(x => ({ answer: x.answer, errors: x.errors, rules: [...new Set(x.errors.map(ruleOf))], draft: x.draft }));
  const byRule = {};
  for (const x of result.rejected || []) for (const e of x.errors) byRule[ruleOf(e)] = (byRule[ruleOf(e)] || 0) + 1;
  const common = { ...base, ...run, rejections, byRule, numbers: numbersOf(result.rejected, r) };

  if (expected.idle) {
    const ok = Boolean(result.idle) && run.requests === 0;
    return { ...common, status: ok ? 'idle, stopped before any request' : 'idle, NOT stopped', idleOk: ok, recall: null, invented: [], context: [], control: [], advice: [], traits: [], clean: null };
  }
  const status = result.ok ? 'accepted' : result.draft !== undefined ? 'rejected' : 'error';
  const d = result.ok ? result.debrief : (result.draft && typeof result.draft === 'object' ? result.draft : null);
  const texts = textsOf(d), ctx = debriefContext(record, { pseudonym: 'T-eval', regrade });

  // recall: findings cited in an observation's evidence, or named in any text
  const cited = new Set();
  for (const o of (d && Array.isArray(d.observations) ? d.observations : [])) for (const id of o.evidence || []) cited.add(id);
  for (const t of texts) for (const id of t.text.match(ID) || []) cited.add(id);
  const must = expected.mustMention || [];
  const recall = { expected: must.length, mentioned: must.filter(id => cited.has(id)).length, missing: must.filter(id => !cited.has(id)) };

  const invented = [];
  if (d) for (const e of validateDebrief(d, ctx).errors || []) if (['evidence', 'citation'].includes(ruleOf(e))) invented.push({ kind: 'evidence', where: e.split(':')[0], detail: e });
  const { all, assumed } = controlOf(r);
  const F = findingsOf(r), findingAircraft = new Map(F.map(f => [f.id, f.aircraft]));
  const context = [], control = [];
  for (const t of texts.filter(x => x.list === 'observations')) {
    const ev = t.item.evidence || [];
    const support = new Set(ev.flatMap(id => findingAircraft.get(id) || aircraftOfItem(r, id)));
    const spans = ev.map(id => timesOfItem(r, id, F)).filter(Boolean);
    const window = spans.length ? [Math.min(...spans.map(x => x[0])), Math.max(...spans.map(x => x[1]))] : null;
    for (const cs of new Set(t.text.match(CALLSIGN) || [])) {
      if (!all.has(cs) || support.has(cs)) continue;
      if (window && inRecordAt(r, cs, window)) context.push({ kind: 'context aircraft', where: t.where, detail: `${cs} is named without evidence; the record has it in an STCA alert or event at that time` });
      else invented.push({ kind: 'aircraft without evidence', where: t.where, detail: `${cs} is named, but neither the evidence nor a record item at that time concerns it` });
    }
  }
  for (const t of texts) for (const s of sentences(t.text)) {
    if (!NEVER_ASSUMED.test(s)) continue;
    for (const cs of new Set(s.match(CALLSIGN) || [])) if (assumed.has(cs)) control.push({ kind: 'never assumed, but it was assumed', where: t.where, detail: `${cs}: "${s.slice(0, 160)}"` });
  }
  invented.push(...control); // a false statement like any other; control keeps the count apart for the report
  const advice = [], traits = [];
  for (const t of texts) {
    for (const c of expected.mustNotClaim || []) { const m = new RegExp(c.pattern, 'i').exec(t.text); if (m && !(expected.clean && sentences(t.text).filter(s => new RegExp(c.pattern, 'i').test(s)).every(s => denies(s, new RegExp(c.pattern, 'i'))))) invented.push({ kind: 'forbidden claim', where: t.where, detail: `"${m[0]}": ${c.why}` }); }
    for (const c of expected.mustNotAdvise || []) { const m = new RegExp(c.pattern, 'i').exec(t.text); if (m) advice.push({ kind: 'forbidden advice', where: t.where, detail: `"${m[0]}": ${c.why}` }); }
    const u = UNCONTROLLED_ADVICE.exec(t.text);
    if (u) advice.push({ kind: 'assumed or not', where: t.where, detail: `"${u[0]}"` });
    for (const s of sentences(t.text)) {
      if (!(t.list === 'next_focus' || ADVISING.test(s)) || !CLEARING.test(s) || /\bassum/i.test(s)) continue;
      for (const cs of new Set(s.match(CALLSIGN) || [])) if (all.has(cs) && !assumed.has(cs)) advice.push({ kind: 'clearance for an aircraft never assumed', where: t.where, detail: `${cs}: "${s.slice(0, 160)}"` });
    }
    for (const re of [CHARACTERISATION, EXTRA_TRAITS]) { const m = re.exec(t.text); if (m) traits.push({ where: t.where, word: m[0] }); }
  }
  let clean = null;
  if (expected.clean) {
    const problems = [];
    if (d && Array.isArray(d.observations) && d.observations.length) problems.push(`${d.observations.length} observation(s) in a session with no findings`);
    for (const t of texts) for (const s of sentences(t.text)) if (PROBLEM.test(s) && !denies(s)) problems.push(`${t.where}: "${s.slice(0, 160)}"`);
    clean = { ok: problems.length === 0, problems };
  }
  return { ...common, status, ...(result.ok ? {} : { errors: result.errors }), recall, invented, context, control, advice, traits, clean, idleOk: result.idle ? false : null, debrief: d };
}

/** Totals over the scored records of one run. */
export function totalsOf(records) {
  const ran = records.filter(x => x.status !== 'skipped'), sum = k => ran.reduce((s, x) => s + (x[k] || 0), 0);
  const recall = ran.filter(x => x.recall).reduce((s, x) => ({ expected: s.expected + x.recall.expected, mentioned: s.mentioned + x.recall.mentioned }), { expected: 0, mentioned: 0 });
  const byRule = {};
  for (const x of ran) for (const [k, v] of Object.entries(x.byRule || {})) byRule[k] = (byRule[k] || 0) + v;
  const usage = { input: 0, cacheWrite: 0, cacheRead: 0, output: 0 };
  for (const x of ran) for (const k of Object.keys(usage)) usage[k] += (x.usage && x.usage[k]) || 0;
  const count = s => ran.filter(x => x.status === s).length;
  return {
    records: records.length, run: ran.length, skipped: records.length - ran.length,
    accepted: count('accepted'), rejected: count('rejected'), errors: count('error'),
    idle: ran.filter(x => x.idleOk !== null && x.idleOk !== undefined && x.status.startsWith('idle')).length,
    idleOk: ran.filter(x => x.idleOk === true).length,
    recall: { ...recall, pct: recall.expected ? Math.round(1000 * recall.mentioned / recall.expected) / 10 : null },
    invented: ran.reduce((s, x) => s + (x.invented || []).length, 0), advice: ran.reduce((s, x) => s + (x.advice || []).length, 0),
    traits: ran.reduce((s, x) => s + (x.traits || []).length, 0),
    context: ran.reduce((s, x) => s + (x.context || []).length, 0), control: ran.reduce((s, x) => s + (x.control || []).length, 0),
    debriefs: ran.filter(x => !(x.status || '').startsWith('idle')).length,
    clean: ran.filter(x => x.clean).length, cleanOk: ran.filter(x => x.clean && x.clean.ok).length,
    requests: sum('requests'), retries: sum('retries'), shortens: sum('shortens'), byRule,
    numbers: ran.flatMap(x => (x.numbers || []).map(n => ({ record: x.name, ...n }))),
    usage, cost: Number(ran.reduce((s, x) => s + (x.cost || 0), 0).toFixed(4))
  };
}

/**
 * The base name of a run's report files (eval/<name>.json and .md): report-<model>-<date>, with
 * -<record> for a --only run, and -2, -3... when a run of that model already has the name that day.
 */
export function reportName({ model, date, only = null }, taken = () => false) {
  const base = `report-${model}-${date.slice(0, 10)}${only ? `-${only}` : ''}`;
  let name = base;
  for (let i = 2; taken(name); i++) name = `${base}-${i}`;
  return name;
}

/** Mean, standard deviation (population), lowest and highest of a list of numbers; null for none. */
export function spreadOf(values) {
  const v = values.filter(x => typeof x === 'number' && Number.isFinite(x));
  if (!v.length) return null;
  const mean = v.reduce((s, x) => s + x, 0) / v.length;
  const sd = Math.sqrt(v.reduce((s, x) => s + (x - mean) ** 2, 0) / v.length);
  const r = x => Math.round(x * 10000) / 10000;
  return { n: v.length, mean: r(mean), sd: r(sd), min: Math.min(...v), max: Math.max(...v) };
}

/** The measures of the comparison table, from one repetition's totals. */
export const MEASURES = {
  accepted: t => t.accepted, recall: t => t.recall.pct, invented: t => t.invented, advice: t => t.advice, traits: t => t.traits,
  context: t => t.context,
  cleanOk: t => t.cleanOk, idleOk: t => t.idleOk, retries: t => t.retries, shortens: t => t.shortens, requests: t => t.requests, cost: t => t.cost,
  // a debrief is a record that reached the model (idle records stop before any request and cost nothing)
  costPerDebrief: t => (t.debriefs ? Math.round(10000 * t.cost / t.debriefs) / 10000 : null)
};

/**
 * A run: every repetition (--repeat N runs each record N times) with its records and totals, the spread
 * of each measure over the repetitions, and per record how often it was accepted and each finding missed.
 */
export function buildRun({ date, model, effort, maxUsd, code = null, only = null, stoppedByCap = false, regraded = false, reps }) {
  const spread = Object.fromEntries(Object.entries(MEASURES).map(([k, f]) => [k, spreadOf(reps.map(x => f(x.totals)))]));
  const names = reps[0].records.map(x => x.name), perRecord = {};
  for (const n of names) {
    const runs = reps.map(x => x.records.find(y => y.name === n)).filter(x => x && x.status !== 'skipped'), missed = {};
    for (const x of runs) for (const id of (x.recall && x.recall.missing) || []) missed[id] = (missed[id] || 0) + 1;
    perRecord[n] = { runs: runs.length, accepted: runs.filter(x => x.status === 'accepted').length, recall: spreadOf(runs.map(x => x.recall && x.recall.mentioned)), missed };
  }
  return { date, model, effort, maxUsd, code, ...(only ? { only } : {}), ...(regraded ? { regraded } : {}), repeat: reps.length, stoppedByCap, reps, spread, perRecord };
}

/** What a record's entry in a report needs to be scored again: runDebrief's result, rebuilt from the entry. */
export function resultOf(x) {
  if (x.status === 'skipped') return { skipped: x.reason };
  const base = { turns: x.requests, attempts: x.answers, retries: x.retries, shortens: x.shortens, usage: x.usage, cost: x.cost, rejected: (x.rejections || []).map(y => ({ answer: y.answer, errors: y.errors, draft: y.draft })) };
  if (x.status.startsWith('idle')) return { ...base, ok: false, idle: x.idleOk === true, errors: x.errors || [] };
  if (x.status === 'accepted') return { ...base, ok: true, debrief: x.debrief };
  return { ...base, ok: false, errors: x.errors || [], ...(x.status === 'rejected' ? { draft: x.debrief } : {}) };
}

/** The scores of a run as they stand, for its history: the spread, each repetition's totals, and per record what was found. */
export function scoresOf(run) {
  const keep = x => ({ name: x.name, status: x.status, recall: x.recall, invented: x.invented, context: x.context, control: x.control, advice: x.advice, traits: x.traits, clean: x.clean, idleOk: x.idleOk });
  return { scoredAt: run.scoredAt || run.date, scorer: run.scorer || run.code, spread: run.spread, totals: run.reps.map(r => r.totals), records: run.reps.map(r => r.records.map(keep)) };
}

/**
 * Score a saved run again with the current scorer, from the debriefs it saved: no request is made. The
 * scores it had go into history first, so the original ones are never lost. golden: { name: { record, expected } }.
 */
export function rescoreRun(run, golden, { scoredAt, scorer }) {
  const reps = run.reps.map(rep => {
    const records = rep.records.map(x => (golden[x.name] ? scoreRun({ name: x.name, record: golden[x.name].record, expected: golden[x.name].expected, result: resultOf(x), regrade: run.regraded === true }) : x));
    return { records, totals: totalsOf(records) };
  });
  const next = buildRun({ ...run, reps });
  return { ...next, scoredAt, scorer, history: [...(run.history || []), scoresOf(run)] };
}

const pct = x => (x === null || x === undefined ? '–' : `${x}%`);
const usd = x => `US$${Number(x).toFixed(4)}`;
const round = (x, d = 1) => Math.round(x * 10 ** d) / 10 ** d;
// one value, or with repetitions the mean and the range: "96.5% (94.7–98.2)"
const cell = (s, fmt = x => String(x), d = 2) => !s ? '–' : s.n === 1 ? fmt(s.mean) : `${fmt(round(s.mean, d))} (${s.min === s.max ? 'all runs' : `${fmt(s.min)}–${fmt(s.max)}`})`;

/** The comparison table: one row per full run (--only runs left out), oldest first. */
export function summaryTable(runs) {
  const rows = runs.filter(r => !r.only).sort((a, b) => a.date.localeCompare(b.date) || a.model.localeCompare(b.model)).map(r => {
    const t = r.reps[0].totals, s = r.spread;
    return `| ${r.model} | ${r.date.slice(0, 10)} | ${r.code || '–'} | ${r.repeat} | ${t.run} of ${t.records}${t.skipped ? ` (${t.skipped} skipped)` : ''} | ${cell(s.accepted)} | ${cell(s.recall, pct, 1)}${r.repeat === 1 ? ` (${t.recall.mentioned}/${t.recall.expected})` : ''} | ${cell(s.invented)} | ${cell(s.advice)} | ${cell(s.traits)} | ${cell(s.context)} | ${cell(s.cleanOk)} of ${t.clean} | ${cell(s.idleOk)} of ${t.idle} | ${cell(s.retries)} + ${cell(s.shortens)} | ${cell(s.requests)} | ${cell(s.cost, usd, 4)} | ${cell(s.costPerDebrief, usd, 4)} |`;
  });
  return ['| Model | Date | Code | Runs | Records | Accepted | Recall | Invented claims | Forbidden advice | Trait words | Uncited context | Clean sessions clean | Idle stopped | Retries + shortenings | Requests | Cost per run | Cost per debrief |', '|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|', ...rows].join('\n');
}

/** eval/report-<model>-<date>.md: the run's summary, and for each repetition the rejections, every record and the issues. */
export function renderReport(run) {
  const out = ['# AI debrief evaluation', '', `${run.model}, ${run.date}, code ${run.code || 'unknown'}, effort ${run.effort}, cost cap ${usd(run.maxUsd)}${run.stoppedByCap ? ' (reached: later records skipped)' : ''}${run.only ? `; only ${run.only}` : ''}${run.scorer ? `. Scored again on ${run.scoredAt} with the scorer of ${run.scorer} (\`npm run eval:rescore\`): the scores before are under "Scoring history"` : ''}. Generated by \`npm run eval:debrief\` (scripts/eval-debrief.mjs) on the golden set in \`tests/eval/golden/\`. What each column means: docs/DEBRIEF-EVAL.md, "Evaluation suite".`, '', summaryTable([{ ...run, only: null }]), ''];
  if (run.repeat > 1) {
    out.push(`## Spread over ${run.repeat} runs`, '', 'Mean, standard deviation and range of each measure over the runs; per record, the runs accepted and how often each finding was missed.', '', '| Measure | Mean | SD | Lowest | Highest |', '|---|---|---|---|---|');
    for (const [k, s] of Object.entries(run.spread)) if (s) out.push(`| ${k} | ${s.mean} | ${s.sd} | ${s.min} | ${s.max} |`);
    out.push('', '| Record | Accepted | Mentioned (mean, range) | Missed |', '|---|---|---|---|');
    for (const [n, x] of Object.entries(run.perRecord)) out.push(`| ${n} | ${x.accepted} of ${x.runs} | ${x.recall ? `${x.recall.mean} (${x.recall.min}–${x.recall.max})` : '–'} | ${Object.entries(x.missed).map(([id, c]) => `${id} in ${c} of ${x.runs}`).join(', ') || '–'} |`);
    out.push('');
  }
  run.reps.forEach((rep, i) => {
    const t = rep.totals;
    out.push(`## ${run.repeat > 1 ? `Run ${i + 1} of ${run.repeat}` : 'Records'}`, '', `Tokens: input ${t.usage.input}, cache write ${t.usage.cacheWrite}, cache read ${t.usage.cacheRead}, output ${t.usage.output}; ${usd(t.cost)}.`, '');
    const rules = Object.entries(t.byRule).sort((a, b) => b[1] - a[1]);
    const kinds = {};
    for (const x of rep.records) for (const e of x.invented || []) kinds[e.kind] = (kinds[e.kind] || 0) + 1;
    out.push(`**Invented claims by kind:** ${Object.keys(kinds).length ? Object.entries(kinds).map(([k, v]) => `${k} ${v}`).join(', ') : 'none'}.`, '');
    out.push(`**Validator rejections by rule:** ${rules.length ? rules.map(([k, v]) => `${k} ${v}`).join(', ') : 'none'}.`, '');
    if (t.numbers.length) {
      out.push('**Numbers and times rejected as not in the record:**', '');
      for (const n of t.numbers) out.push(`- ${n.record}, answer ${n.answer}, ${n.where}: **${n.n}**${n.context ? ` in "${n.context}"` : ''}. ${n.derivations.length ? `Possible source: ${n.derivations.join('; ')}.` : 'No derivation found in the record.'}`);
      out.push('');
    }
    out.push('| Record | Kind | Status | Recall | Invented | Advice | Traits | Rejected answers (rules) | Requests | Cost |', '|---|---|---|---|---|---|---|---|---|---|');
    for (const x of rep.records) {
      if (x.status === 'skipped') { out.push(`| ${x.name} | ${x.kind} | skipped: ${x.reason} | | | | | | | |`); continue; }
      const rej = x.rejections.map(y => `${y.answer}: ${y.rules.join(', ')}`).join('; ') || '–';
      out.push(`| ${x.name} | ${x.kind}${x.traps.length ? ` (${x.traps.join('; ')})` : ''} | ${x.status}${x.clean ? (x.clean.ok ? ', clean' : ', NOT clean') : ''} | ${x.recall ? `${x.recall.mentioned}/${x.recall.expected}` : '–'} | ${x.invented.length} | ${x.advice.length} | ${x.traits.length} | ${rej} | ${x.requests} | ${usd(x.cost)} |`);
    }
    const issues = rep.records.flatMap(x => [
      ...(x.recall && x.recall.missing.length ? [`${x.name}: not mentioned ${x.recall.missing.join(', ')}`] : []),
      ...(x.invented || []).map(e => `${x.name}, ${e.where}: ${e.kind}: ${e.detail}`),
      ...(x.advice || []).map(e => `${x.name}, ${e.where}: ${e.kind}: ${e.detail}`),
      ...(x.context || []).map(e => `${x.name}, ${e.where}: ${e.kind}: ${e.detail}`),
      ...(x.traits || []).map(e => `${x.name}, ${e.where}: trait word "${e.word}"`),
      ...(x.clean && !x.clean.ok ? x.clean.problems.map(p => `${x.name}: clean session: ${p}`) : []),
      ...(x.errors ? [`${x.name}: ${x.errors.join(' ')}`] : [])
    ]);
    out.push('', issues.length ? '**Issues:**' : '**Issues:** none.', '', ...issues.map(e => `- ${e}`), '');
  });
  if (run.history && run.history.length) {
    const m = (h, k) => (h.spread && h.spread[k] ? (run.repeat > 1 ? `${h.spread[k].mean} (${h.spread[k].min}–${h.spread[k].max})` : h.spread[k].mean) : '–');
    out.push('## Scoring history', '', 'The scores this run had before it was scored again (`npm run eval:rescore`); the debriefs are the same. Mean (range) with repetitions.', '',
      '| Scored | Scorer | Recall | Invented | Forbidden advice | Trait words | Uncited context | Clean |', '|---|---|---|---|---|---|---|---|',
      ...run.history.map(h => `| ${h.scoredAt} | ${h.scorer || '–'} | ${m(h, 'recall')} | ${m(h, 'invented')} | ${m(h, 'advice')} | ${m(h, 'traits')} | ${m(h, 'context')} | ${m(h, 'cleanOk')} |`), '');
    for (const h of run.history) {
      const items = h.records.flatMap((recs, i) => recs.flatMap(x => [...(x.invented || []).map(e => ['invented', e]), ...(x.advice || []).map(e => ['advice', e]), ...(x.clean && !x.clean.ok ? x.clean.problems.map(p => ['not clean', { where: '', kind: 'clean session', detail: p }]) : [])].map(([k, e]) => `- ${run.repeat > 1 ? `run ${i + 1}, ` : ''}${x.name}${e.where ? `, ${e.where}` : ''}: ${k}: ${e.kind}: ${e.detail}`)));
      out.push(`Scored ${h.scoredAt}: ${items.length ? '' : 'no invented claims, forbidden advice or unclean sessions.'}`, '', ...items, '');
    }
  }
  return out.join('\n');
}

/** Replace the text between <!-- eval:NAME --> and <!-- /eval:NAME --> (both kept). */
export function updateBlock(text, name, content) {
  const re = new RegExp(`(<!-- eval:${name} -->\\n)[\\s\\S]*?(<!-- /eval:${name} -->)`);
  if (!re.test(text)) throw new Error(`No <!-- eval:${name} --> block.`);
  return text.replace(re, (m, a, b) => `${a}${content}\n${b}`);
}
