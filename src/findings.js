// Findings: what a session record shows the trainee did outside the limits, each with the record
// entries it rests on. DOM-free; reads a record (src/records.js, version 3), never a Sim.
// A finding: { id, t, type, label, refs (ids of timeline events E, clearances C, injects I and STCA
// alerts S in the record), aircraft, measured, limit, competency, text }. Measured values and limits
// come only from the record and from GRADING, ROUTINE, SEPARATION and CIVMIL; nothing is scored.
import { TYPES, GRADING, ROUTINE, SEPARATION, CIVMIL } from './sim.js';
import { COMPETENCY_NAMES, COMPETENCIES, NOT_OBSERVED } from './competencies.js';
import { upgradeRecord, ID_PREFIX } from './records.js';
import { fmtT } from './geo.js';

const [SA, , SEP, COM, CRD, NRS, , WLM] = COMPETENCY_NAMES;

export const FINDING_TYPES = {
  late_assume: 'Late assume',
  late_transfer: 'Late transfer',
  wrong_xfl: 'Wrong exit level',
  los: 'Loss of separation',
  stca_unresolved: 'STCA alert not resolved',
  late_response: 'Late response',
  inject_objective_missed: 'Inject objective not met',
  say_again: 'Clearance on a busy frequency'
};

/**
 * competency: the competency of each finding type; the two inject types take injectCompetency of
 * the inject's type instead, one of that type's COMPETENCIES.
 * stcaResponseS: an STCA alert on our traffic needs a clearance to either aircraft within this long
 * from the alert's start, or from when the trainee could first clear either aircraft if that is later. Not resolved: no such clearance while the alert still shows at the limit,
 * or a loss of separation (whatever the response). An alert that ends before the limit without a
 * clearance and without a loss is not a finding.
 * notResponse: clearances that do not count as a response to an alert (they move no aircraft).
 * sayAgainResults: clearance results that are the trainee's "say again" (a clearance on a busy
 * frequency); the pseudo-pilot's own "say again" is the instructor's, so it is not one.
 */
export const FINDINGS = {
  competency: { late_assume: SA, late_transfer: CRD, wrong_xfl: CRD, los: SEP, stca_unresolved: SEP, say_again: COM },
  injectCompetency: {
    CLIMB_REQUEST: WLM, LEVEL_BUST: SA, WEATHER_CELL: NRS, RADIO_FAILURE: SEP, EMERGENCY_DESCENT: NRS,
    MILITARY_TSA: CRD, POPUP_TRAFFIC: SEP, COORD_REQUEST: CRD, LATE_TRANSFER: CRD, READBACK_ERROR: COM,
    SIMILAR_CALLSIGN: COM, COMLOSS: NRS, OAT_FORMATION: CRD, TSA_EXTENSION: CRD
  },
  stcaResponseS: 60,
  notResponse: /^(assume|transfer at |military notified|emergency acknowledged|acknowledged:|refused:)/,
  sayAgainResults: ['blocked']
};

/** Inject types graded on a response time: the limit in seconds and where it comes from. */
export const RESPONSE_LIMITS = {
  LEVEL_BUST: { s: GRADING.LEVEL_BUST.reclearS, source: 'GRADING.LEVEL_BUST.reclearS' },
  CLIMB_REQUEST: { s: GRADING.CLIMB_REQUEST.answerS, source: 'GRADING.CLIMB_REQUEST.answerS' },
  COORD_REQUEST: { s: GRADING.COORD_REQUEST.answerS, source: 'GRADING.COORD_REQUEST.answerS' },
  EMERGENCY_DESCENT: { s: GRADING.EMERGENCY_DESCENT.ackS, source: 'GRADING.EMERGENCY_DESCENT.ackS' },
  LATE_TRANSFER: { s: GRADING.LATE_TRANSFER.assumeS, source: 'GRADING.LATE_TRANSFER.assumeS' },
  COMLOSS: { s: CIVMIL.notifyS, source: 'CIVMIL.notifyS' },
  OAT_FORMATION: { s: CIVMIL.coordS, source: 'CIVMIL.coordS' }
};

const CALLSIGN = /\b[A-Z]{3}\d[0-9A-Z]{0,4}\b/g;
const callsigns = s => [...new Set(String(s || '').match(CALLSIGN) || [])];
const sec = (value, source) => ({ value, unit: 's', source });

/**
 * Response to each STCA alert on our traffic: the first clearance to either aircraft that went through
 * (result ok, and one that moves an aircraft) from `from` until the alert ended. `from` is the later of
 * the alert's start and the first moment the trainee could clear either aircraft (clearableAt; a record
 * without it counts from the alert's start). `until` is the alert's end, or the end of the session for
 * one still open then; a clearance at that second or later came after the alert and does not count.
 * [{ alert, from, until, response: { s, clearance } | null }], in the record's order.
 */
export function alertResponses(record, o = {}) {
  const r = upgradeRecord(record), cfg = { ...FINDINGS, ...o };
  return r.alerts.filter(a => a.ours).map(a => {
    const from = Math.max(a.t, a.clearableAt ?? a.t), until = a.end ?? r.elapsedS;
    const c = r.clearances.find(x => (x.cs === a.a || x.cs === a.b) && x.t >= from && x.t < until && x.result === 'ok' && !cfg.notResponse.test(x.text));
    return { alert: a, from, until, response: c ? { s: c.t - from, clearance: c } : null };
  });
}

/**
 * The findings of a record, in time order, with ids F1, F2, ...
 * Settings from FINDINGS, overridden by `o`.
 */
export function findingsOf(record, o = {}) {
  const r = upgradeRecord(record), cfg = { ...FINDINGS, ...o }, out = [];
  const add = (f, competency = cfg.competency[f.type]) => out.push({ ...f, label: FINDING_TYPES[f.type], competency });
  const after = (cs, t, re) => r.clearances.find(c => c.cs === cs && c.t >= t && re.test(c.text));
  let m;

  for (const e of r.timeline) {
    if ((m = /^Late assume (\S+)$/.exec(e.text))) {
      const cs = m[1], called = e.t - ROUTINE.assumeGraceS - 1; // marked the first second past the grace period
      const c = after(cs, e.t, /^assume$/);
      add({ t: e.t, type: 'late_assume', refs: c ? [e.id, c.id] : [e.id], aircraft: [cs],
        measured: c ? sec(c.t - called, 'assume clearance') : null, limit: sec(ROUTINE.assumeGraceS, 'ROUTINE.assumeGraceS'),
        text: c ? `${cs} assumed ${c.t - called} s after it was transferred and in the sector (limit ${ROUTINE.assumeGraceS} s).` : `${cs} in the sector and not assumed within ${ROUTINE.assumeGraceS} s; never assumed.` });
    } else if ((m = /^Late transfer (\S+)$/.exec(e.text))) {
      add({ t: e.t, type: 'late_transfer', refs: [e.id], aircraft: [m[1]], measured: null,
        limit: { value: null, unit: null, source: 'ROUTINE: transfer before the flight leaves the sector' },
        text: `${m[1]} left the sector, or reached its exit or the hand-off, still assumed: not transferred.` });
    } else if ((m = /^Wrong exit level (\S+): FL(\d+), agreed FL(\d+)$/.exec(e.text))) {
      const cs = m[1], c = r.clearances.find(x => x.cs === cs && x.t === e.t && /^transfer at FL/.test(x.text));
      add({ t: e.t, type: 'wrong_xfl', refs: c ? [e.id, c.id] : [e.id], aircraft: [cs],
        measured: { value: +m[2], unit: 'FL', source: 'cleared level at transfer' }, limit: { value: +m[3], unit: 'FL', source: 'agreed exit level' },
        text: `${cs} transferred at FL${m[2]}; the agreed exit level was FL${m[3]}.` });
    } else if ((m = /^Loss of separation (\S+) \/ (\S+)$/.exec(e.text))) {
      const pair = [m[1], m[2]], s = r.alerts.find(a => a.losAt === e.t && samePair(a, pair));
      add({ t: e.t, type: 'los', refs: s ? [e.id, s.id] : [e.id], aircraft: pair,
        measured: s ? { value: s.minNM, unit: 'NM', ft: s.minFt, source: 'closest while separation was lost' } : null,
        limit: { value: SEPARATION.lateralNM, unit: 'NM', ft: s ? s.vminFt : SEPARATION.verticalFt, source: 'SEPARATION' },
        text: s ? `${pair.join(' / ')}: ${s.minNM.toFixed(1)} NM and ${s.minFt} ft at the closest; minima ${SEPARATION.lateralNM} NM or ${s.vminFt} ft.` : `${pair.join(' / ')}: separation lost (no alert log in this record for the distances).` });
    }
  }

  for (const { alert: s, from, until, response: rsp } of alertResponses(r, cfg)) {
    const lim = cfg.stcaResponseS, timely = rsp && rsp.s <= lim;
    const showingAtLimit = until - from > lim; // an alert still open at the end shows until then
    if (s.losAt === null && (timely || !showingAtLimit)) continue;
    const los = s.losAt === null ? null : r.timeline.find(e => e.t === s.losAt && /^Loss of separation /.test(e.text) && samePair(s, e.text.slice(19).split(' / ')));
    const counted = from > s.t ? `, counted from ${fmtT(from)} when one of them was first on your frequency` : '';
    const first = rsp ? `first clearance after ${rsp.s} s (${rsp.clearance.cs} ${rsp.clearance.text})${counted}` : null;
    let said;
    if (s.losAt !== null && (!rsp || rsp.clearance.t > s.losAt)) said = `no clearance before separation was lost at ${fmtT(s.losAt)}${first ? `; ${first}` : ''}`;
    else if (!rsp) said = `no clearance to either aircraft before the ${s.end === null ? 'session' : 'alert'} ended${counted}`;
    else said = `${first}${s.losAt === null ? `, limit ${lim} s` : `; separation was lost at ${fmtT(s.losAt)}`}`;
    add({ t: s.t, type: 'stca_unresolved', refs: [s.id, ...(rsp ? [rsp.clearance.id] : []), ...(los ? [los.id] : [])], aircraft: [s.a, s.b],
      measured: rsp ? sec(rsp.s, 'from the alert, or from when either aircraft was first on your frequency if later, to the first clearance to either aircraft before the alert ended') : null, limit: sec(lim, 'FINDINGS.stcaResponseS'),
      text: `STCA ${s.a} / ${s.b}: ${said}.` });
  }

  for (const c of r.clearances) {
    if (!cfg.sayAgainResults.includes(c.result)) continue;
    add({ t: c.t, type: 'say_again', refs: [c.id], aircraft: [c.cs], measured: null,
      limit: { value: null, unit: null, source: 'RADIO: one transmission at a time; wait for the readback' },
      text: `"${c.text}" to ${c.cs} while the frequency was busy: the pilot asked to say again.` });
  }

  for (const i of r.injects) {
    if (!i.result || i.result.state !== 'not met') continue;
    const mark = r.timeline.find(e => e.text === `${i.label}${i.target ? ` · ${i.target}` : ''}: not met (${i.result.reason})`);
    // graded on a response time: answered after the limit, or not at all (measured null), is a late response
    const lim = RESPONSE_LIMITS[i.type], late = !!lim && (i.result.t === null || i.result.t > lim.s);
    const aircraft = [...new Set([...callsigns(i.target), ...callsigns(i.result.reason)])];
    add({ t: mark ? mark.t : i.firedAt ?? i.min * 60, type: late ? 'late_response' : 'inject_objective_missed', refs: mark ? [i.id, mark.id] : [i.id], aircraft,
      measured: i.result.t === null ? null : sec(i.result.t, 'grading'),
      limit: late ? sec(lim.s, lim.source) : { value: null, unit: null, source: `GRADING.${i.type}: ${GRADING[i.type].text}` },
      text: `${TYPES[i.type]}: ${i.result.reason}.` }, cfg.injectCompetency[i.type]);
  }

  return out.sort((a, b) => a.t - b.t || Object.keys(FINDING_TYPES).indexOf(a.type) - Object.keys(FINDING_TYPES).indexOf(b.type))
    .map((f, k) => ({ id: `F${k + 1}`, ...f }));
}
const samePair = (s, pair) => [s.a, s.b].sort().join(' ') === [...pair].sort().join(' ');

/**
 * Check findings against their record: ids F1.. used once, a known type and competency, and every
 * ref an id in the record whose entry names the finding's aircraft. Returns { ok: true } or
 * { ok: false, errors }.
 */
export function validateFindings(findings, record) {
  const r = upgradeRecord(record), errors = [], byId = new Map(), seen = new Set();
  for (const list of Object.keys(ID_PREFIX)) for (const x of r[list] || []) byId.set(x.id, { list, x });
  const names = ({ list, x }) => (list === 'timeline' ? x.text : list === 'clearances' ? x.cs : list === 'injects' ? `${x.target || ''} ${x.result ? x.result.reason : ''}` : `${x.a} ${x.b}`);
  if (!Array.isArray(findings)) return { ok: false, errors: ['findings must be a list.'] };
  findings.forEach((f, k) => {
    const n = `Finding ${k + 1}`;
    if (!f || !/^F[1-9]\d*$/.test(f.id)) { errors.push(`${n}: id must be F and a number.`); return; }
    if (seen.has(f.id)) errors.push(`${n}: id ${f.id} is used twice.`);
    seen.add(f.id);
    if (!FINDING_TYPES[f.type]) errors.push(`${f.id}: unknown type ${JSON.stringify(f.type)}.`);
    if (!COMPETENCY_NAMES.includes(f.competency)) errors.push(`${f.id}: unknown competency ${JSON.stringify(f.competency)}.`);
    if (typeof f.t !== 'number' || !Number.isFinite(f.t)) errors.push(`${f.id}: t must be a number of seconds.`);
    if (!Array.isArray(f.refs) || !f.refs.length) { errors.push(`${f.id}: refs must list at least one id from the record.`); return; }
    const found = f.refs.map(id => byId.get(id));
    f.refs.forEach((id, j) => { if (!found[j]) errors.push(`${f.id}: ${JSON.stringify(id)} is not an id in the record.`); });
    for (const cs of f.aircraft || []) if (!found.some(e => e && names(e).includes(cs))) errors.push(`${f.id}: ${cs} is in none of the entries it refers to.`);
  });
  return errors.length ? { ok: false, errors } : { ok: true };
}

/**
 * Per competency, the ten names in COMPETENCY_NAMES order (as in the exercise brief): the findings
 * and their types, and the inject objectives graded in this session for each competency the inject
 * type exercises (COMPETENCIES, as in the brief). status: 'not observed' (NOT_OBSERVED: the simulator
 * cannot see it), 'not exercised' (no findings and no inject objectives in this session), or
 * 'exercised'. Counts only; no score.
 */
export function competencySummary(findings, record) {
  const r = upgradeRecord(record);
  return COMPETENCY_NAMES.map(name => {
    const fs = findings.filter(f => f.competency === name), byType = {};
    for (const f of fs) byType[f.type] = (byType[f.type] || 0) + 1;
    const objectives = r.injects.filter(i => COMPETENCIES[i.type].includes(name));
    const graded = objectives.filter(i => i.result && i.result.state !== 'pending');
    const status = NOT_OBSERVED.includes(name) ? 'not observed' : fs.length || objectives.length ? 'exercised' : 'not exercised';
    return { name, status, findings: fs.length, byType, injects: objectives.length, injectsMet: graded.filter(i => i.result.state === 'met').length, injectsNotMet: graded.filter(i => i.result.state === 'not met').length };
  });
}

/** The words a view shows for a competency's status. */
export const STATUS_TEXT = { 'not observed': 'not observed by the simulator', 'not exercised': 'not exercised in this session' };

/** A summary row in words: { findings, objectives } for an exercised competency, else { status }. */
export function summaryWords(c) {
  if (c.status !== 'exercised') return { status: STATUS_TEXT[c.status] };
  const other = c.injects - c.injectsMet - c.injectsNotMet;
  return {
    findings: `${c.findings} finding${c.findings === 1 ? '' : 's'}${c.findings ? ` (${Object.entries(c.byType).map(([t, n]) => `${typeWords(t)} ${n}`).join(', ')})` : ''}`,
    objectives: c.injects ? `${c.injectsMet} met, ${c.injectsNotMet} not met${other ? `, ${other} not graded` : ''}` : 'none'
  };
}

/** An STCA alert and its response, in words, for the PDF's alert list. */
export function alertWords(a, rsp, limitS = FINDINGS.stcaResponseS, from = a.t) {
  const at = t => (t === null ? '—' : fmtT(t));
  const counted = from > a.t ? `, counted from ${at(from)} (first on your frequency)` : '';
  const resp = rsp ? `first clearance after ${rsp.s} s (${rsp.clearance.id} ${rsp.clearance.cs} ${rsp.clearance.text})${counted}, ${rsp.s <= limitS ? 'within' : 'over'} ${limitS} s` : a.ours ? `no clearance to either aircraft before the ${a.end === null ? 'session' : 'alert'} ended${counted}` : 'not our traffic';
  return `${a.id}  ${a.a} / ${a.b}: from ${at(a.t)} to ${a.end === null ? 'the end of the session' : at(a.end)}; ${resp}${a.losAt === null ? '' : `; separation lost ${at(a.losAt)}, closest ${a.minNM} NM / ${a.minFt} ft`}`;
}

/** A finding type in running text: "late assume 2", "STCA alert not resolved 3" (acronyms keep their capitals). */
export const typeWords = t => FINDING_TYPES[t].replace(/^[A-Z][a-z]/, m => m.toLowerCase());

/** A measured value or a limit in words: "70 s", "FL340", "0.08 NM / 300 ft"; "—" for none. */
export function quantity(q) {
  if (!q || q.value === null || q.value === undefined) return '—';
  if (q.unit === 'FL') return `FL${String(q.value).padStart(3, '0')}`;
  return `${q.value} ${q.unit}${q.ft !== undefined && q.ft !== null ? ` / ${q.ft} ft` : ''}`;
}
