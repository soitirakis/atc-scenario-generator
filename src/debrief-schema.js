// AI debrief output: the JSON schema Claude must answer in, and the validator its answer must pass
// before anyone sees it. DOM-free, no network; used by scripts/debrief.mjs. The debrief explains the
// findings (src/findings.js): it never adds a finding or a score, and every observation cites ids
// that exist in the record.
import { COMPETENCY_NAMES, NOT_OBSERVED } from './competencies.js';
import { normNumber, replaceableName, nameRegExp } from './debrief-tools.js';

/** Competencies an observation or a focus may name: the ten, less the two the simulator cannot observe. */
export const OBSERVED_COMPETENCIES = COMPETENCY_NAMES.filter(c => !NOT_OBSERVED.includes(c));

/** Limits on the answer, checked by validateDebrief (structured outputs cannot express lengths). */
export const DEBRIEF_LIMITS = { summaryChars: 1200, textChars: 600, items: 12, observations: 5 };

/**
 * An error a shorter answer fixes, and nothing else: a text or the summary over its length, a list over
 * its number of items. scripts/debrief-lib.mjs gives these more attempts that only ask to shorten.
 */
export const isLengthError = e => / is \d+ characters, \d+ over the \d+ limit\.$| has \d+ items, \d+ over the \d+ limit[.:]/.test(e);

/** An id of the record or of a finding, as written in a text: F7, E12, C4, I2, S1 (not FL340 or a callsign). */
export const MENTIONED_ID = /(?<![\w-])[FECIS][1-9]\d*(?![\w-])/g;

/** Safety impact of a finding type, for the order of observations: a loss of separation, then STCA, then the rest. */
export const SAFETY_RANK = { los: 0, stca_unresolved: 1 };
const rankOf = type => SAFETY_RANK[type] ?? 2;

/**
 * Words that characterise the trainee instead of describing what happened ("loses the picture",
 * "struggled", "careless"): judgements are the instructor's. A short list, not a guarantee; the eval
 * plan (docs/DEBRIEF-EVAL.md) checks the rest by reading.
 */
export const CHARACTERISATION = /\b(lose|loses|lost|losing) (the|his|her|their) picture\b|\bstruggl\w*|\bcareless\w*|\bsloppy\b|\bhesitan\w*|\bnervous\w*|\bpanic\w*|\bcomplacen\w*|\boverwhelm\w*|\bexcellent\b|\bpoor(ly)?\b|\bweak(ness|ly)?\b|\b(good|great|bad) job\b|\blacks?\b|\blacking\b|\bunaware\b|\bfail(ed|s)? to notice\b/i;

/**
 * Advice to act on an aircraft whatever its control state (busy.json: "give a level or heading as soon as
 * two aircraft converge, assumed or not"). The trainee clears only aircraft under its control; for one it
 * never assumed, the advice is to assume it first.
 */
/** Altitude wording for flight levels: en route, levels change by a level change, a climb or a descent. */
export const LEVEL_WORDING = /\baltitude[ -]changes?\b|\bchanges? (of|in) altitude\b|\bchanged (its |their |the )?altitude\b|\baltitude (clearance|bust|deviation)s?\b/i;
export const UNCONTROLLED_ADVICE = /\bassumed or not\b|\bwhether (or not )?(it|they|the \w+) (was|were|is|are|had been|have been) assumed\b|\b(even|also) (if|when|though) (it|they|the \w+) (was|were|is|are|had|has|have)( not|n't)( yet)?( been)? assumed\b|\bregardless of (whether|control|its control|their control)\b|\bwithout assuming (it|them)( first)?\b/i;

/**
 * Advice to act on traffic already handed on (easy.json: "Keep listening for and acting on level busts
 * and requests, including those from recently transferred traffic").
 */
export const TRANSFERRED_TRAFFIC_ADVICE = /\b(act(ing)? on|answer(ing)?|respond(ing)? to|re-?clear(ing)?|listen(ing)? for)\b[^.]{0,80}\b(recently |just[- ])?transferred (traffic|aircraft|flights?)\b/i;
/** A sentence that advises (next time, should...), and one that acts on an aircraft: together, advice to act on it. */
export const ADVISING = /\b(next time|should|could|consider|make sure|keep|aim to|try to|watch|remember)\b/i;
const ACTING = /\b(re-?clear\w*|answer\w*|respond\w*|correct\w*|act(ing)? on|climb|descend|turn)\b/i;

const cited = { type: 'array', items: { type: 'string' } };
/** The answer's shape, sent as output_config.format; validateDebrief checks it again, with the ids. */
export const DEBRIEF_SCHEMA = {
  type: 'object',
  properties: {
    summary: { type: 'string' },
    observations: { type: 'array', items: { type: 'object', properties: { text: { type: 'string' }, competency: { type: 'string', enum: OBSERVED_COMPETENCIES }, evidence: cited }, required: ['text', 'competency', 'evidence'], additionalProperties: false } },
    strengths: { type: 'array', items: { type: 'object', properties: { text: { type: 'string' }, evidence: cited }, required: ['text', 'evidence'], additionalProperties: false } },
    next_focus: { type: 'array', items: { type: 'object', properties: { text: { type: 'string' }, competency: { type: 'string', enum: OBSERVED_COMPETENCIES } }, required: ['text', 'competency'], additionalProperties: false } }
  },
  required: ['summary', 'observations', 'strengths', 'next_focus'],
  additionalProperties: false
};

// a score or a rating in words: "score", "rated", "grade B", "out of"
const SCORE = /\bout of\b|\bscor(e|es|ed|ing)\b|\brat(ing|ed)\b|\bgrade [A-F]\b/i;
// numbers as they stand in a text: not inside an id or a level (F12, FL340, ROT344), thousands with commas
const NUMBER = /(?<![\w.])\d{1,3}(?:,\d{3})+(?:\.\d+)?(?![\w.])|(?<![\w.])\d+(?:\.\d+)?(?![\w])/g;

/**
 * The numbers in a text: no percentage, no x/10 or x/100; a session time (mm:ss) only if the input has
 * that time (ctx.times), checked whole; "N/M" and "N of M" only for a count the input has (ctx.pairs);
 * any other number only if the input has it (ctx.numbers). Returns error lines.
 */
// source: what the numbers must come from, in the errors ('record'; the brief's narrative says 'brief')
export function numberErrors(where, t, ctx, { source = 'record', counts = 'a count in this session (requests answered, injects fired, objectives met or not met, findings of a type out of all findings)' } = {}) {
  const errors = [], spans = [];
  const inSpan = i => spans.some(([a, b]) => i >= a && i < b);
  for (const m of t.matchAll(/(?<![\w.])(\d+(?:\.\d+)?)\s*(%|percent\b)/gi)) { spans.push([m.index, m.index + m[0].length]); errors.push(`${where}: no percentages ("${m[0]}").`); }
  for (const m of t.matchAll(/(?<![\w.:])(\d{1,3}):(\d{2})(?![\w:]|\.\d)/g)) {
    spans.push([m.index, m.index + m[0].length]);
    const time = `${m[1].padStart(2, '0')}:${m[2]}`;
    if (!ctx.times.has(time)) errors.push(`${where}: the time ${m[0]} is not in the ${source}; use only the times you read.`);
  }
  for (const m of t.matchAll(/(?<![\w.])(\d+)\s*(\/|\bof\b)\s*(\d+)(?!\w|\.\d)/g)) { // a full stop may end the sentence
    if (inSpan(m.index)) continue;
    spans.push([m.index, m.index + m[0].length]);
    const n = normNumber(m[1]), d = normNumber(m[3]);
    if (m[2] === '/' && (d === '10' || d === '100')) errors.push(`${where}: "${m[0]}" reads as a score; no x/10 or x/100.`);
    else if (!ctx.pairs.has(`${n}/${d}`)) errors.push(`${where}: "${m[0]}" is not ${counts}.`);
  }
  for (const m of t.matchAll(NUMBER)) {
    if (!inSpan(m.index) && !ctx.numbers.has(normNumber(m[0]))) errors.push(`${where}: the number ${m[0]} is not in the ${source}; use only the numbers you read.`);
  }
  return errors;
}
const isStr = v => typeof v === 'string';

/**
 * Check an answer against the schema and the record. `ctx` (from debriefContext): numbers and pairs
 * (the numbers and N/M counts in the input; see numberErrors), findingIds (Set),
 * ids (Set of every timeline event, clearance, inject and STCA alert id), findingCompetency (Map id ->
 * competency), names (the trainee's and instructor's real names: none may appear as a whole word),
 * pseudonym (the trainee's id, which is not a name).
 * Returns { ok: true } or { ok: false, errors } in plain words, which go back to Claude on a retry.
 */
export function validateDebrief(d, ctx) {
  const errors = [], L = DEBRIEF_LIMITS;
  if (!d || typeof d !== 'object' || Array.isArray(d)) return { ok: false, errors: ['The answer must be a JSON object.'] };
  for (const k of Object.keys(d)) if (!DEBRIEF_SCHEMA.required.includes(k)) errors.push(`Unknown field "${k}": only summary, observations, strengths and next_focus.`);
  if (!isStr(d.summary) || !d.summary.trim()) errors.push('summary must be text.');
  else if (d.summary.length > L.summaryChars) errors.push(`summary is ${d.summary.length} characters, ${d.summary.length - L.summaryChars} over the ${L.summaryChars} limit.`);
  for (const k of ['observations', 'strengths', 'next_focus']) {
    if (!Array.isArray(d[k])) errors.push(`${k} must be a list.`);
    else if (d[k].length > L.items) errors.push(`${k} has ${d[k].length} items, ${d[k].length - L.items} over the ${L.items} limit.`);
  }
  // a wrong shape stops here; a length over its limit does not, so every other error is known too and
  // a length-only rejection really is one
  if (errors.some(e => !isLengthError(e))) return { ok: false, errors };

  const texts = [['summary', d.summary]];
  const known = id => ctx.findingIds.has(id) || ctx.ids.has(id);
  // the summary names the findings the observations had no room for: every id it names must exist
  for (const id of new Set(d.summary.match(MENTIONED_ID) || [])) if (!known(id)) errors.push(`summary: "${id}" is not a finding or an event in this record.`);
  const text = (where, x) => {
    if (!isStr(x.text) || !x.text.trim()) { errors.push(`${where}: text must be text.`); return; }
    if (x.text.length > L.textChars) errors.push(`${where}: text is ${x.text.length} characters, ${x.text.length - L.textChars} over the ${L.textChars} limit.`);
    texts.push([where, x.text]);
  };
  const evidence = (where, x) => {
    if (!Array.isArray(x.evidence) || !x.evidence.length || !x.evidence.every(isStr)) { errors.push(`${where}: evidence must list at least one id.`); return []; }
    for (const id of x.evidence) if (!known(id)) errors.push(`${where}: "${id}" is not a finding or an event in this record.`);
    // every id the text names is cited, so the rules on findings (kinds, competency, order) see it
    if (isStr(x.text)) for (const id of new Set(x.text.match(MENTIONED_ID) || [])) {
      if (!x.evidence.includes(id)) errors.push(`${where}: the text names ${id} but the evidence does not cite it; cite every id the text names${known(id) ? '' : ` (and ${id} is not in this record)`}.`);
    }
    return x.evidence;
  };
  const shape = (where, x, keys) => {
    if (!x || typeof x !== 'object' || Array.isArray(x)) { errors.push(`${where} must be an object.`); return false; }
    for (const k of Object.keys(x)) if (!keys.includes(k)) errors.push(`${where}: unknown field "${k}".`);
    return true;
  };

  if (ctx.findingIds.size && !d.observations.length) errors.push('There are findings, so there must be at least one observation explaining them.');
  if (d.observations.length > L.observations) errors.push(`observations has ${d.observations.length} items, ${d.observations.length - L.observations} over the ${L.observations} limit: keep the ${L.observations} with the most safety impact.`);
  let lastRank = -1;
  d.observations.forEach((o, k) => {
    const where = `Observation ${k + 1}`;
    if (!shape(where, o, ['text', 'competency', 'evidence'])) return;
    text(where, o);
    const ev = evidence(where, o), fs = ev.filter(id => ctx.findingIds.has(id));
    // an observation explains findings: one with none of them would be a new finding
    if (ev.length && !fs.length) errors.push(`${where}: it must cite at least one finding (F...): observations explain findings, they do not add new ones.`);
    if (!OBSERVED_COMPETENCIES.includes(o.competency)) errors.push(`${where}: competency must be one of: ${OBSERVED_COMPETENCIES.join(', ')}.`);
    else if (fs.length && !fs.some(id => ctx.findingCompetency.get(id) === o.competency)) errors.push(`${where}: competency "${o.competency}" is not the competency of any finding it cites (${[...new Set(fs.map(id => ctx.findingCompetency.get(id)))].join(', ')}).`);
    const info = fs.map(id => [id, ctx.findingInfo && ctx.findingInfo.get(id)]).filter(([, x]) => x);
    // an inject that fired after its aircraft was transferred was not the trainee's to act on: the
    // observation may describe it, never advise acting on it (easy.json: "Next time: ... re-clear any
    // deviation from the cleared level within 60 s", for a level bust 14 s after the transfer)
    if (typeof o.text === 'string') for (const [id, x] of info) {
      if (!x.afterTransfer) continue;
      const s = o.text.split(/(?<=[.;!?])\s+/).find(y => ADVISING.test(y) && ACTING.test(y));
      if (s) errors.push(`${where}: ${id}'s inject fired after ${x.afterTransfer.cs} was transferred (${x.afterTransfer.transferred}, inject at ${x.afterTransfer.fired}): it was no longer the trainee's aircraft. Say so, and give no advice to act on it ("${s.slice(0, 80)}").`);
    }
    // findings of different kinds go together only as one chain of events: they share an aircraft
    for (let x = 0; x < info.length; x++) for (let y = x + 1; y < info.length; y++) {
      const [ia, a] = info[x], [ib, b] = info[y];
      if (a.kind !== b.kind && !a.aircraft.some(c => b.aircraft.includes(c))) errors.push(`${where}: groups ${ia} (${a.what}) with ${ib} (${b.what}): findings of different kinds on different aircraft go in separate observations.`);
    }
    // ordered by safety impact: the most serious finding an observation cites sets its rank
    if (info.length) {
      const rank = Math.min(...info.map(([, x]) => rankOf(x.type)));
      if (rank < lastRank) errors.push(`${where}: order the observations by safety impact: losses of separation first, then STCA alerts, then the rest.`);
      lastRank = Math.max(lastRank, rank);
    }
  });
  d.strengths.forEach((s, k) => {
    const where = `Strength ${k + 1}`;
    if (!shape(where, s, ['text', 'evidence'])) return;
    text(where, s);
    for (const id of evidence(where, s)) if (ctx.findingIds.has(id)) errors.push(`${where}: "${id}" is a finding; a strength cites the events, clearances or injects that went well.`);
  });
  d.next_focus.forEach((n, k) => {
    const where = `Next focus ${k + 1}`;
    if (!shape(where, n, ['text', 'competency'])) return;
    text(where, n);
    if (!OBSERVED_COMPETENCIES.includes(n.competency)) errors.push(`${where}: competency must be one of: ${OBSERVED_COMPETENCIES.join(', ')}.`);
  });

  for (const [where, t] of texts) {
    if (LEVEL_WORDING.test(t)) errors.push(`${where}: "${t.match(LEVEL_WORDING)[0]}": for flight levels write "level change", "climb" or "descend", never "altitude change".`);
    if (CHARACTERISATION.test(t)) errors.push(`${where}: "${t.match(CHARACTERISATION)[0]}" characterises the trainee; describe what happened and leave judgements to the instructor.`);
    if (UNCONTROLLED_ADVICE.test(t)) errors.push(`${where}: "${t.match(UNCONTROLLED_ADVICE)[0]}": advise clearances only for aircraft under the trainee's control; for one it never assumed, the advice is to assume it first.`);
    if (TRANSFERRED_TRAFFIC_ADVICE.test(t)) errors.push(`${where}: "${t.match(TRANSFERRED_TRAFFIC_ADVICE)[0]}": traffic already transferred is no longer the trainee's; give no advice to act on it.`);
    if (SCORE.test(t)) errors.push(`${where}: no scores, ratings or percentages; explain the findings instead ("${t.match(SCORE)[0]}").`);
    errors.push(...numberErrors(where, t, ctx));
    // a name as a whole word, never inside an id, a callsign or a number; the pseudonym is not a name.
    // A short or numeric name ("1", "A") cannot be told from ordinary text, and is never sent anyway.
    const clean = ctx.pseudonym ? t.split(ctx.pseudonym).join(' ') : t;
    if (ctx.names.some(n => replaceableName(n) && nameRegExp(n).test(clean))) errors.push(`${where}: names a person; write "the trainee" instead.`);
  }
  return errors.length ? { ok: false, errors } : { ok: true };
}

/** The answer's text as JSON: { ok, value } or { ok: false, errors }. */
export function parseDebrief(text) {
  try { return { ok: true, value: JSON.parse(text) }; } catch (e) { return { ok: false, errors: [`The answer is not valid JSON (${e.message}).`] }; }
}
