// AI debrief output: the JSON schema Claude must answer in, and the validator its answer must pass
// before anyone sees it. DOM-free, no network; used by scripts/debrief.mjs. The debrief explains the
// findings (src/findings.js): it never adds a finding or a score, and every observation cites ids
// that exist in the record.
import { COMPETENCY_NAMES, NOT_OBSERVED } from './competencies.js';

/** Competencies an observation or a focus may name: the ten, less the two the simulator cannot observe. */
export const OBSERVED_COMPETENCIES = COMPETENCY_NAMES.filter(c => !NOT_OBSERVED.includes(c));

/** Limits on the answer, checked by validateDebrief (structured outputs cannot express lengths). */
export const DEBRIEF_LIMITS = { summaryChars: 1200, textChars: 600, items: 12 };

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

// a score or a rating in any form: "7/10", "85%", "score", "rated", "grade B"
const SCORE = /\b\d+(\.\d+)?\s*(%|percent\b)|\b\d+(\.\d+)?\s*\/\s*\d+\b|\bout of \d+\b|\bscor(e|es|ed|ing)\b|\brat(ing|ed)\b|\bgrade [A-F]\b/i;
const isStr = v => typeof v === 'string';

/**
 * Check an answer against the schema and the record. `ctx` (from debriefContext): findingIds (Set),
 * ids (Set of every timeline event, clearance, inject and STCA alert id), findingCompetency (Map id ->
 * competency), names (strings that must not appear: the trainee's and instructor's real names).
 * Returns { ok: true } or { ok: false, errors } in plain words, which go back to Claude on a retry.
 */
export function validateDebrief(d, ctx) {
  const errors = [], L = DEBRIEF_LIMITS;
  if (!d || typeof d !== 'object' || Array.isArray(d)) return { ok: false, errors: ['The answer must be a JSON object.'] };
  for (const k of Object.keys(d)) if (!DEBRIEF_SCHEMA.required.includes(k)) errors.push(`Unknown field "${k}": only summary, observations, strengths and next_focus.`);
  if (!isStr(d.summary) || !d.summary.trim()) errors.push('summary must be text.');
  else if (d.summary.length > L.summaryChars) errors.push(`summary is longer than ${L.summaryChars} characters.`);
  for (const k of ['observations', 'strengths', 'next_focus']) {
    if (!Array.isArray(d[k])) errors.push(`${k} must be a list.`);
    else if (d[k].length > L.items) errors.push(`${k} has more than ${L.items} items.`);
  }
  if (errors.length) return { ok: false, errors };

  const texts = [['summary', d.summary]];
  const known = id => ctx.findingIds.has(id) || ctx.ids.has(id);
  const text = (where, x) => {
    if (!isStr(x.text) || !x.text.trim()) { errors.push(`${where}: text must be text.`); return; }
    if (x.text.length > L.textChars) errors.push(`${where}: text is longer than ${L.textChars} characters.`);
    texts.push([where, x.text]);
  };
  const evidence = (where, x) => {
    if (!Array.isArray(x.evidence) || !x.evidence.length || !x.evidence.every(isStr)) { errors.push(`${where}: evidence must list at least one id.`); return []; }
    for (const id of x.evidence) if (!known(id)) errors.push(`${where}: "${id}" is not a finding or an event in this record.`);
    return x.evidence;
  };
  const shape = (where, x, keys) => {
    if (!x || typeof x !== 'object' || Array.isArray(x)) { errors.push(`${where} must be an object.`); return false; }
    for (const k of Object.keys(x)) if (!keys.includes(k)) errors.push(`${where}: unknown field "${k}".`);
    return true;
  };

  if (ctx.findingIds.size && !d.observations.length) errors.push('There are findings, so there must be at least one observation explaining them.');
  d.observations.forEach((o, k) => {
    const where = `Observation ${k + 1}`;
    if (!shape(where, o, ['text', 'competency', 'evidence'])) return;
    text(where, o);
    const ev = evidence(where, o), fs = ev.filter(id => ctx.findingIds.has(id));
    // an observation explains findings: one with none of them would be a new finding
    if (ev.length && !fs.length) errors.push(`${where}: it must cite at least one finding (F...): observations explain findings, they do not add new ones.`);
    if (!OBSERVED_COMPETENCIES.includes(o.competency)) errors.push(`${where}: competency must be one of: ${OBSERVED_COMPETENCIES.join(', ')}.`);
    else if (fs.length && !fs.some(id => ctx.findingCompetency.get(id) === o.competency)) errors.push(`${where}: competency "${o.competency}" is not the competency of any finding it cites (${[...new Set(fs.map(id => ctx.findingCompetency.get(id)))].join(', ')}).`);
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
    if (SCORE.test(t)) errors.push(`${where}: no scores, ratings or percentages; explain the findings instead ("${t.match(SCORE)[0]}").`);
    for (const n of ctx.names) if (n && t.toLowerCase().includes(n.toLowerCase())) errors.push(`${where}: names a person; refer to "the trainee" instead.`);
  }
  return errors.length ? { ok: false, errors } : { ok: true };
}

/** The answer's text as JSON: { ok, value } or { ok: false, errors }. */
export function parseDebrief(text) {
  try { return { ok: true, value: JSON.parse(text) }; } catch (e) { return { ok: false, errors: [`The answer is not valid JSON (${e.message}).`] }; }
}
