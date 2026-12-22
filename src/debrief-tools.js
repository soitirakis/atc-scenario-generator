// AI debrief tools: what Claude may read from a session record, and nothing else. DOM-free, no
// network; scripts/debrief.mjs sends DEBRIEF_TOOLS to the API and answers each call with run().
// Never sent: the trainee's and instructor's names, the instructor remarks, the radar snapshots, the
// replay's action log, the trainee's view log, the scenario title, the record id and the date. Pseudonymisation is structural: the trainee field is the
// pseudonymous id, and ids, callsigns, numbers and times are never rewritten. Only the free text of the
// objective and the criteria (typed by the instructor) is searched for a name, as a whole word.
import { GRADING, TYPES, TARGETING, START_ASSUME } from './sim.js';
import { upgradeRecord, byTrainee } from './records.js';
import { regradeRecord, gradingNote } from './regrade.js';
import { findingsOf, competencySummary, alertResponses } from './findings.js';
import { fmtT } from './geo.js';

const tool = (name, description, properties = {}) => ({
  name, description, strict: true,
  input_schema: { type: 'object', properties, required: Object.keys(properties), additionalProperties: false }
});
const CALLSIGN = { type: 'string', description: 'Callsign as in the record, e.g. ROT344' };

/** The tools Claude may call, all read-only over the record. */
export const DEBRIEF_TOOLS = [
  tool('list_findings', 'Every finding of the session: id (F1...), time, type, aircraft, measured value against the limit, competency, a sentence, and the record ids it rests on (E timeline events, C clearances, I injects, S STCA alerts).'),
  tool('get_events', 'Timeline events (E...) between two session times, in seconds from the start, both included.', { from: { type: 'integer', description: 'Seconds from the start' }, to: { type: 'integer', description: 'Seconds from the start' } }),
  tool('get_clearances', 'Every clearance and controller action for one aircraft (C...), with the time and how it ended (ok, blocked on a busy frequency, no reply, unable, say again).', { callsign: CALLSIGN }),
  tool('get_aircraft', 'What the record holds about one aircraft: its control state (assumed at the start of the session, assumed by the trainee, or never assumed, and when it was transferred; for records saved before version 5, inferred and said so), the timeline events, clearances, STCA alerts (with the response time, when it starts counting and when either aircraft was first on the trainee\'s frequency), injects and findings that name it.', { callsign: CALLSIGN }),
  tool('get_grading', 'One inject (I1, I2, ...): type, when it fired, the aircraft or area, its objective from the grading rules, the result and the reason, and the timeline events about it.', { inject: { type: 'string', description: 'Inject id, e.g. I2' } })
];

/** A number as validateDebrief compares them: "03" and "3", "0.10" and "0.1" are the same. */
export const normNumber = s => String(Number(String(s).replace(/,/g, '')));
const escapeRe = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * A name that can be replaced in free text: 2 characters or more and not digits only. A shorter or
 * numeric name ("1", "A") would match ordinary words and numbers, so text holding it is dropped instead.
 */
export const replaceableName = n => n.length >= 2 && !/^\d+$/.test(n);
/** The name as a whole word or phrase, any case, any spacing: not inside another word, id or number. */
export const nameRegExp = n => new RegExp(`(?<![\\p{L}\\p{N}_])${n.split(/\s+/).map(escapeRe).join('\\s+')}(?![\\p{L}\\p{N}_])`, 'giu');

/**
 * Free text with the names taken out: a replaceable name becomes `pseudonym`; a text that holds any
 * other name as a whole word is dropped (null). Everything else is returned as it is.
 */
export function freeText(text, names, pseudonym) {
  let t = String(text);
  for (const n of names) {
    if (!nameRegExp(n).test(t)) continue;
    if (!replaceableName(n)) return null;
    t = t.replace(nameRegExp(n), pseudonym);
  }
  return t;
}

/**
 * Everything the debrief agent works with, for one record: the overview sent in the first message,
 * run(name, input) for the tools, and what validateDebrief needs (ids, findingIds, findingCompetency,
 * names). `pseudonym`: the trainee's id in everything sent (scripts/debrief-lib.mjs pseudonymOf).
 */
// The record is read re-graded with the current rules where it allows (src/regrade.js): the findings,
// the overview and get_grading use the current results, and say which were re-graded and which come from
// the older engine that saved the record. regrade: false reads the stored results (the eval, for runs
// made before re-grading, so their scores stay comparable).
export function debriefContext(record, { pseudonym, regrade = true }) {
  const g = regradeRecord(record), r = regrade ? g.record : upgradeRecord(record);
  const findings = findingsOf(r), note = regrade ? gradingNote(g) : null;
  const regradedOf = id => (regrade ? g.regraded.find(x => x.id === id) : null), olderOf = id => (regrade ? g.olderEngine.find(x => x.id === id) : null);
  const olderText = id => note.older_engine.find(t => t.startsWith(`${id} `)), regradedText = id => note.regraded.find(t => t.startsWith(`${id} `));
  // longest first, so "Ana Pop" goes before a shorter name inside it
  const names = [r.trainee, r.instructor].map(n => String(n || '').trim().replace(/\s+/g, ' ')).filter(Boolean).sort((a, b) => b.length - a.length);
  const criteria = r.scenario.criteria.map(c => freeText(c, names, pseudonym));
  const objective = freeText(r.scenario.objective, names, pseudonym);
  const at = t => (t === null || t === undefined ? null : fmtT(t));
  const ids = new Set([...r.timeline, ...r.clearances, ...r.injects, ...r.alerts].map(x => x.id));
  const responses = new Map(alertResponses(r).map(x => [x.alert.id, x])); // { from, response }
  // injects answered on their one aircraft (TARGETING) that fired after the trainee had handed it on
  // (records from before #53, when targeting did not check): inject id -> { cs, transferred, fired }
  // (mm:ss). Not the trainee's to act on. A CB cell is not one: requests from any aircraft near it count.
  const handedOff = new Map();
  for (const i of r.injects) {
    if (TARGETING.minStayS[i.type] === undefined || i.type === 'WEATHER_CELL' || !i.target || i.firedAt === null || i.firedAt === undefined) continue;
    const x = r.clearances.find(c => c.cs === i.target && c.result === 'ok' && /^transfer\b/.test(c.text) && c.t <= i.firedAt);
    if (x) handedOff.set(i.id, { cs: i.target, transferred: at(x.t), fired: at(i.firedAt) });
  }
  const afterTransfer = id => { const h = handedOff.get(id); return h ? { after_transfer: `${h.cs} was transferred at ${h.transferred}, before this inject fired at ${h.fired}: it was no longer the trainee's aircraft` } : {}; };
  const injectOf = f => f.refs.find(id => /^I\d/.test(id));
  const engine = id => (id && olderOf(id) ? { older_engine: olderText(id) } : id && regradedOf(id) ? { regraded: regradedText(id) } : {});
  const finding = f => ({ id: f.id, time: at(f.t), type: f.type, label: f.label, aircraft: f.aircraft, measured: f.measured, limit: f.limit, competency: f.competency, text: f.text, rests_on: f.refs, ...afterTransfer(injectOf(f)), ...engine(injectOf(f)) });
  const event = e => ({ id: e.id, time: at(e.t), t: e.t, text: e.text, kind: e.cls === 'a' ? 'alert' : e.cls === 'w' ? 'warning' : e.cls === 'ok' ? 'met' : 'info' });
  const clearance = c => ({ id: c.id, time: at(c.t), callsign: c.cs, text: c.text, result: c.result, ...(byTrainee(c) ? {} : { by: 'system: traffic in the sector when the session started, assumed then; not a trainee action' }) });
  // as seen from cs. The response time counts from response_counted_from: the later of the alert's start
  // and first_on_your_frequency (when the trainee could first clear either aircraft; null in records
  // saved before version 4, which count from the alert's start)
  const alert = (a, cs) => {
    const x = responses.get(a.id), rsp = x && x.response;
    return {
      id: a.id, with: a.a === cs ? a.b : a.a, start: at(a.t), predicted: at(a.predAt), separation_lost: at(a.losAt), ended: a.end === null ? 'after the session' : at(a.end),
      closest_nm: a.minNM, closest_ft: a.minFt, our_traffic: a.ours,
      first_on_your_frequency: at(a.clearableAt), response_counted_from: x ? at(x.from) : null,
      response_s: rsp ? rsp.s : null, response_clearance: rsp ? rsp.clearance.id : null
    };
  };
  const mentions = cs => e => e.text.split(/[\s/:·,()]+/).includes(cs);
  // An aircraft's control state. Traffic in the sector when the session starts is assumed then: version 5
  // logs it ("assumed at start", by: 'system'), so with startControl 'logged' an aircraft with no assume
  // was never assumed. Older records do not log it: a transfer needs an assumed aircraft, so one
  // transferred with no assume was assumed at the start; one the trainee only cleared was assumed at the
  // start or pending (both take clearances); one with a late assume and no assume after was never assumed;
  // otherwise it is unknown. Inferred states say so, and "assume it first" is advised only when true.
  const controlOf = (cs, cl) => {
    const ok = cl.filter(c => c.result === 'ok'), xf = ok.find(c => /^transfer\b/.test(c.text));
    const start = ok.find(c => !byTrainee(c) && c.text === START_ASSUME), as = ok.find(c => byTrainee(c) && c.text === 'assume');
    const until = from => (xf && xf.t >= from ? ` until the transfer at ${at(xf.t)}` : ' to the end of the session');
    const base = { assumed: start ? at(start.t) : as ? at(as.t) : null, assumed_by: start ? 'system, at the start of the session' : as ? 'trainee' : null, transferred: xf ? at(xf.t) : null };
    if (start) return { ...base, state: 'assumed at the start', inferred: false, note: `in the sector when the session started, so assumed then (a system entry, not a trainee action): the trainee's aircraft from 00:00${until(0)}` };
    if (as) return { ...base, state: 'assumed by the trainee', inferred: false, note: `assumed by the trainee at ${at(as.t)}: the trainee's aircraft from then${until(as.t)}` };
    const neverNote = 'never assumed by the trainee: advice is to assume it first, then clear it';
    if (r.startControl === 'logged') return { ...base, state: 'never assumed', inferred: false, note: neverNote };
    const late = r.timeline.some(e => e.text === `Late assume ${cs}`);
    const old = 'this record was saved before version 5, which logs the assumes at the start of the session';
    if (xf) return { ...base, state: 'assumed at the start (inferred)', inferred: true, note: `the trainee transferred it at ${at(xf.t)}, which needs an assumed aircraft, and the log has no assume: it was in the sector when the session started and assumed then (inferred: ${old}). Do not say it was never assumed.` };
    if (late) return { ...base, state: 'never assumed', inferred: false, note: `a late assume is recorded and no assume follows: ${neverNote}` };
    if (ok.some(byTrainee)) return { ...base, state: 'cleared by the trainee (inferred)', inferred: true, note: `the trainee gave it clearances, so it was on the trainee's frequency and clearable: assumed at the start or pending; which is not known (${old}). Do not say it was never assumed.` };
    return { ...base, state: 'unknown', inferred: true, note: `not known whether it was assumed at the start (${old}); the trainee gave it no clearance. Do not say it was never assumed.` };
  };

  const overview = {
    trainee: pseudonym,
    session: { country: r.country, sector: `${r.sectorName} (${r.sector})`, band: r.sectorBand, traffic: r.scenario.difficulty, minutes: r.scenario.duration, completed: r.completed, elapsed: at(r.elapsedS), seed: r.seed },
    objective: objective ?? '(left out: may hold names)', criteria: criteria.filter(c => c !== null),
    ...(objective === null || criteria.includes(null) ? { left_out: 'Parts of the objective or criteria were left out: they may hold names.' } : {}),
    statistics: r.stats,
    ...(note && (note.regraded.length || note.older_engine.length) ? { grading: { ...note, how: 'regraded: results the record allowed to judge again with the current rules; they replace the stored ones, and the findings use them. older_engine: results kept as the engine that saved the record graded them, which a later grading change may affect. The timeline events still show the stored results.' } } : {}),
    start_control: r.startControl === 'logged'
      ? 'logged: traffic in the sector when the session started was assumed then; the clearance log has "assumed at start" for each (a system entry, not a trainee action), so every aircraft\'s control state is known'
      : 'not logged (saved before version 5): which aircraft were assumed at the start is not in the record; get_aircraft infers it and says so',
    injects: r.injects.map(i => ({ id: i.id, type: i.type, label: i.label, minute: i.min, status: i.status, result: i.result ? i.result.state : null })),
    findings: findings.length,
    competencies: competencySummary(findings, r).map(c => ({ name: c.name, status: c.status, findings: c.findings, inject_objectives_met: c.injectsMet, inject_objectives_not_met: c.injectsNotMet })),
    alert_log: !r.alerts.length ? 'not in this record (saved before version 3): unresolved STCA alerts cannot be shown'
      : r.alerts.some(a => a.clearableAt !== null) ? 'recorded; an STCA response time counts from when the trainee could first clear either aircraft, if later than the alert'
        : 'recorded without first-clearable times (saved before version 4): an STCA response time counts from the alert\'s start'
  };

  const TOOLS = {
    list_findings: () => findings.map(finding),
    get_events: ({ from, to }) => {
      if (!Number.isInteger(from) || !Number.isInteger(to) || from < 0 || to < from) return { error: 'from and to must be whole seconds, 0 <= from <= to.' };
      return r.timeline.filter(e => e.t >= from && e.t <= to).slice(0, 200).map(event);
    },
    get_clearances: ({ callsign }) => {
      const list = r.clearances.filter(c => c.cs === callsign);
      return list.length ? list.map(clearance) : { error: `No clearances for ${callsign} in this record.` };
    },
    get_aircraft: ({ callsign }) => {
      const ev = r.timeline.filter(mentions(callsign)), cl = r.clearances.filter(c => c.cs === callsign), al = r.alerts.filter(a => a.a === callsign || a.b === callsign);
      const inj = r.injects.filter(i => String(i.target || '').split(' / ').includes(callsign)), fs = findings.filter(f => f.aircraft.includes(callsign));
      if (!ev.length && !cl.length && !al.length && !inj.length && !fs.length) return { error: `${callsign} is not in this record.` };
      const control = controlOf(callsign, cl);
      return { callsign, control, events: ev.map(event), clearances: cl.map(clearance), stca_alerts: al.map(a => alert(a, callsign)), injects: inj.map(i => i.id), findings: fs.map(f => f.id) };
    },
    get_grading: ({ inject }) => {
      const i = r.injects.find(x => x.id === inject);
      if (!i) return { error: `No inject ${inject}; the injects are ${r.injects.map(x => x.id).join(', ') || 'none'}.` };
      const about = r.timeline.filter(e => e.text.startsWith(`${i.label}${i.target ? ` · ${i.target}` : ''}`) || e.text.startsWith(`${i.label}:`));
      const re = regradedOf(i.id);
      return { id: i.id, type: i.type, label: i.label, minute: i.min, fired: at(i.firedAt), status: i.status, acts_on: i.target, ...afterTransfer(i.id), objective: GRADING[i.type].text, result: i.result, ...(re ? { stored_result: re.stored, regraded: regradedText(i.id) } : {}), ...(olderOf(i.id) ? { older_engine: olderText(i.id) } : {}), events: about.map(event) };
    }
  };

  /** Answer one tool call: { ok: true, content } (JSON text) or { ok: false, content } for an unknown tool. */
  function run(name, input) {
    const fn = TOOLS[name];
    if (!fn) return { ok: false, content: JSON.stringify({ error: `Unknown tool ${name}.` }) };
    const out = fn(input || {}); // system data only: ids, callsigns, numbers, times, rule texts
    return { ok: !(out && out.error), content: JSON.stringify(out) };
  }

  // every number Claude can read (any run of digits, also inside FL340 or 03:01), and the counts it may
  // write as "N of M" / "N/M": requests answered, injects fired, objectives met or not met overall and per
  // competency, findings of a type out of all findings
  const all = JSON.stringify([overview, TOOLS.list_findings(), r.timeline, r.clearances, r.alerts, r.alerts.map(a => alert(a, a.a)), r.injects, r.injects.map(i => GRADING[i.type].text)]);
  const numbers = new Set((all.match(/\d+(?:\.\d+)?/g) || []).map(normNumber));
  // session times (mm:ss) the tools can show: every time in the record's events, clearances, alerts and
  // injects (they hold seconds; the tools print fmtT), and any written out in the overview or findings.
  // A time is checked whole: "06:26" is C6's time, not the numbers 06 and 26.
  const times = new Set(all.match(/\b\d{2,}:\d{2}\b/g) || []);
  const TIME_KEYS = /^(t|firedAt|predAt|losAt|end|clearableAt|answeredAt|elapsedS)$/;
  const walk = v => {
    if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) (TIME_KEYS.test(k) && Number.isFinite(x) ? times.add(fmtT(x)) : walk(x));
  };
  walk([r.timeline, r.clearances, r.alerts, r.injects, { elapsedS: r.elapsedS }]);
  const pairs = new Set(), pair = (n, m) => { if (m > 0 && n <= m) pairs.add(`${n}/${m}`); };
  const st = r.stats, graded = r.injects.filter(i => i.result && i.result.state !== 'pending');
  pair(st.reqAnswered, st.reqs); pair(st.injectsFired, st.injectsTotal);
  pair(graded.filter(i => i.result.state === 'met').length, graded.length); pair(graded.filter(i => i.result.state === 'not met').length, graded.length);
  for (const c of competencySummary(findings, r)) { pair(c.injectsMet, c.injectsMet + c.injectsNotMet); pair(c.injectsNotMet, c.injectsMet + c.injectsNotMet); }
  const byType = {};
  for (const f of findings) byType[f.type] = (byType[f.type] || 0) + 1;
  for (const n of Object.values(byType)) pair(n, findings.length);

  // what validateDebrief needs to check the grouping and the order of observations: each finding's
  // type, its kind (an inject finding's kind includes the inject type: a level bust is not a request) and aircraft
  const injectType = id => (r.injects.find(i => i.id === id) || {}).type;
  const findingInfo = new Map(findings.map(f => {
    const inj = f.refs.find(id => /^I\d/.test(id));
    return [f.id, { type: f.type, label: f.label, kind: inj ? `${f.type}:${injectType(inj)}` : f.type, what: inj ? `${f.label.toLowerCase()}, ${String(TYPES[injectType(inj)]).toLowerCase()}` : f.label.toLowerCase(), aircraft: f.aircraft, ...(inj && handedOff.has(inj) ? { afterTransfer: handedOff.get(inj) } : {}) }];
  }));

  return { overview, run, numbers, times, pairs, ids, findingIds: new Set(findings.map(f => f.id)), findingCompetency: new Map(findings.map(f => [f.id, f.competency])), findingInfo, names, pseudonym };
}
