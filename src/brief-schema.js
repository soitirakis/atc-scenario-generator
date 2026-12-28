// The exercise brief's narrative drafted by Claude (src/brief-core.js): its answer, and the checks it must
// pass before the instructor sees it. The computed brief decides: three short sections of prose, each
// citing the brief items it rests on; numbers and times only from the brief; flight levels as levels,
// never altitudes; no inject, conflict or aircraft the brief does not have. DOM-free.
import { numberErrors } from './debrief-schema.js';
import { BRIEF_ID } from './brief-tools.js';

export const BRIEF_SECTIONS = ['scenario', 'instructor_notes', 'expected_actions'];
export const BRIEF_LABELS = { scenario: 'Scenario description', instructor_notes: 'Instructor notes', expected_actions: 'Expected trainee actions' };
export const BRIEF_LIMITS = { textChars: 900 };

const section = { type: 'object', properties: { text: { type: 'string' }, evidence: { type: 'array', items: { type: 'string' } } }, required: ['text', 'evidence'], additionalProperties: false };
export const BRIEF_SCHEMA = { type: 'object', properties: Object.fromEntries(BRIEF_SECTIONS.map(k => [k, section])), required: BRIEF_SECTIONS, additionalProperties: false };

/** "altitude" for a flight level: en route, levels change by a level change, a climb or a descent. */
export const ALTITUDE = /\baltitudes?\b/i;
const CALLSIGN = /\b[A-Z]{3}\d{1,4}[A-Z]{0,2}\b/g;

/**
 * Words that name an inject, with the types they stand for. A narrative naming one the brief does not
 * have invents an event. Narrower than the brief's hint words (EXERCISE.objectiveWords): "a deviation
 * from the cleared level" is a level bust's, not a CB cell's.
 */
export const INJECT_WORDS = [
  { re: /\blevel bust/i, types: ['LEVEL_BUST'] },
  { re: /\bCB\b|\bcumulonimbus\b|\bweather (cell|deviations?)\b/i, types: ['WEATHER_CELL'] },
  { re: /\bradio failure|\b7600\b/i, types: ['RADIO_FAILURE'] },
  { re: /\bemergenc|\b7700\b|\bmayday\b/i, types: ['EMERGENCY_DESCENT'] },
  { re: /\bmilitary area|\bTSA\b|\bTRA\b/i, types: ['MILITARY_TSA', 'TSA_EXTENSION', 'COMLOSS', 'OAT_FORMATION'] },
  { re: /\bpop.?up\b|\bunplanned (flight|traffic)\b/i, types: ['POPUP_TRAFFIC'] },
  { re: /\b(level|climb) request|\brequests? (a )?(higher level|climb)\b/i, types: ['CLIMB_REQUEST'] },
  { re: /\bexit level (change|coordination)|\bcoordination request\b/i, types: ['COORD_REQUEST'] },
  { re: /\blate transfer|\bwithout (a )?transfer\b/i, types: ['LATE_TRANSFER'] },
  { re: /\b(read.?back error|wrong read.?back)\b/i, types: ['READBACK_ERROR'] },
  { re: /\bsimilar call.?signs?\b/i, types: ['SIMILAR_CALLSIGN'] },
  { re: /\bCOMLOSS\b|\bQRA\b|\bscramble/i, types: ['COMLOSS'] },
  { re: /\bOAT\b|\bformation\b/i, types: ['OAT_FORMATION'] }
];

const isStr = v => typeof v === 'string';

/**
 * Check a narrative against the schema and the brief. ctx: from briefContext (ids, numbers, times,
 * pairs, callsigns, injectTypes). Returns { ok: true } or { ok: false, errors } in plain words, which go
 * back to Claude on a retry.
 */
export function validateBriefDraft(d, ctx) {
  if (!d || typeof d !== 'object' || Array.isArray(d)) return { ok: false, errors: ['The answer must be a JSON object.'] };
  const errors = [], extra = Object.keys(d).filter(k => !BRIEF_SECTIONS.includes(k));
  if (extra.length) errors.push(`Unknown section${extra.length > 1 ? 's' : ''} ${extra.join(', ')}: the sections are ${BRIEF_SECTIONS.join(', ')}.`);
  for (const k of BRIEF_SECTIONS) {
    const s = d[k], where = BRIEF_LABELS[k];
    if (!s || !isStr(s.text) || !Array.isArray(s.evidence) || !s.evidence.every(isStr)) { errors.push(`${where}: needs { text, evidence: [ids] }.`); continue; }
    const t = s.text.trim();
    if (!t) { errors.push(`${where}: the text is empty.`); continue; }
    if (t.length > BRIEF_LIMITS.textChars) errors.push(`${where}: the text is ${t.length} characters, ${t.length - BRIEF_LIMITS.textChars} over the ${BRIEF_LIMITS.textChars} limit.`);
    if (!s.evidence.length) errors.push(`${where}: cite at least one brief item (an inject I…, a conflict K…, the peak P1, an objective O… or a warning W…).`);
    for (const id of s.evidence) if (!ctx.ids.has(id)) errors.push(`${where}: "${id}" is not an item of this brief.`);
    for (const id of new Set(t.match(BRIEF_ID) || [])) if (!s.evidence.includes(id)) errors.push(`${where}: ${id} is named in the text but not in its evidence; cite every item you name.`);
    errors.push(...numberErrors(where, t, ctx, { source: 'brief', counts: 'a count in the brief' }));
    const alt = t.match(ALTITUDE);
    if (alt) errors.push(`${where}: "${alt[0]}": these are flight levels; write "level", "level change", "climb" or "descend", never "altitude".`);
    for (const w of INJECT_WORDS) {
      const m = t.match(w.re);
      if (m && !w.types.some(x => ctx.injectTypes.has(x))) errors.push(`${where}: "${m[0]}" names an inject this brief does not have; write only about the injects, conflicts and traffic it lists.`);
    }
    for (const cs of new Set(t.match(CALLSIGN) || [])) if (!ctx.callsigns.has(cs)) errors.push(`${where}: ${cs} is not an aircraft of this brief's injects or conflicts.`);
  }
  return errors.length ? { ok: false, errors } : { ok: true };
}
