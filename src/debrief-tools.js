// AI debrief tools: what Claude may read from a session record, and nothing else. DOM-free, no
// network; scripts/debrief.mjs sends DEBRIEF_TOOLS to the API and answers each call with run().
// Never sent: the trainee's and instructor's names (the trainee is a pseudonymous id; any name in a
// text is replaced), the instructor remarks, the radar snapshots, the record id and the date.
import { GRADING } from './sim.js';
import { upgradeRecord } from './records.js';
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
  tool('get_aircraft', 'What the record holds about one aircraft: the timeline events, clearances, STCA alerts (with the response time), injects and findings that name it.', { callsign: CALLSIGN }),
  tool('get_grading', 'One inject (I1, I2, ...): type, when it fired, the aircraft or area, its objective from the grading rules, the result and the reason, and the timeline events about it.', { inject: { type: 'string', description: 'Inject id, e.g. I2' } })
];

/** A number as validateDebrief compares them: "03" and "3", "0.10" and "0.1" are the same. */
export const normNumber = s => String(Number(String(s).replace(/,/g, '')));
const escapeRe = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Everything the debrief agent works with, for one record: the overview sent in the first message,
 * run(name, input) for the tools, and what validateDebrief needs (ids, findingIds, findingCompetency,
 * names). `pseudonym`: the trainee's id in everything sent (scripts/debrief-lib.mjs pseudonymOf).
 */
export function debriefContext(record, { pseudonym }) {
  const r = upgradeRecord(record), findings = findingsOf(r);
  const names = [r.trainee, r.instructor].map(n => String(n || '').trim()).filter(Boolean);
  const nameRe = names.length ? new RegExp(names.map(escapeRe).sort((a, b) => b.length - a.length).join('|'), 'gi') : null;
  // a name typed into an objective, a criterion or a title becomes the pseudonym
  const scrub = v => (typeof v === 'string' ? (nameRe ? v.replace(nameRe, pseudonym) : v) : Array.isArray(v) ? v.map(scrub) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, scrub(x)])) : v);
  const at = t => (t === null || t === undefined ? null : fmtT(t));
  const ids = new Set([...r.timeline, ...r.clearances, ...r.injects, ...r.alerts].map(x => x.id));
  const responses = new Map(alertResponses(r).map(x => [x.alert.id, x.response]));
  const finding = f => ({ id: f.id, time: at(f.t), type: f.type, label: f.label, aircraft: f.aircraft, measured: f.measured, limit: f.limit, competency: f.competency, text: f.text, rests_on: f.refs });
  const event = e => ({ id: e.id, time: at(e.t), t: e.t, text: e.text, kind: e.cls === 'a' ? 'alert' : e.cls === 'w' ? 'warning' : e.cls === 'ok' ? 'met' : 'info' });
  const clearance = c => ({ id: c.id, time: at(c.t), callsign: c.cs, text: c.text, result: c.result });
  const alert = (a, cs) => { // as seen from cs
    const rsp = responses.get(a.id);
    return { id: a.id, with: a.a === cs ? a.b : a.a, start: at(a.t), predicted: at(a.predAt), separation_lost: at(a.losAt), ended: a.end === null ? 'after the session' : at(a.end), closest_nm: a.minNM, closest_ft: a.minFt, our_traffic: a.ours, response_s: rsp ? rsp.s : null, response_clearance: rsp ? rsp.clearance.id : null };
  };
  const mentions = cs => e => e.text.split(/[\s/:·,()]+/).includes(cs);

  const overview = scrub({
    trainee: pseudonym,
    session: { country: r.country, sector: `${r.sectorName} (${r.sector})`, band: r.sectorBand, traffic: r.scenario.difficulty, minutes: r.scenario.duration, completed: r.completed, elapsed: at(r.elapsedS), seed: r.seed },
    objective: r.scenario.objective, criteria: r.scenario.criteria,
    statistics: r.stats,
    injects: r.injects.map(i => ({ id: i.id, type: i.type, label: i.label, minute: i.min, status: i.status, result: i.result ? i.result.state : null })),
    findings: findings.length,
    competencies: competencySummary(findings, r).map(c => ({ name: c.name, status: c.status, findings: c.findings, inject_objectives_met: c.injectsMet, inject_objectives_not_met: c.injectsNotMet })),
    alert_log: r.alerts.length ? 'recorded' : 'not in this record (saved before version 3): unresolved STCA alerts cannot be shown'
  });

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
      return { callsign, events: ev.map(event), clearances: cl.map(clearance), stca_alerts: al.map(a => alert(a, callsign)), injects: inj.map(i => i.id), findings: fs.map(f => f.id) };
    },
    get_grading: ({ inject }) => {
      const i = r.injects.find(x => x.id === inject);
      if (!i) return { error: `No inject ${inject}; the injects are ${r.injects.map(x => x.id).join(', ') || 'none'}.` };
      const about = r.timeline.filter(e => e.text.startsWith(`${i.label}${i.target ? ` · ${i.target}` : ''}`) || e.text.startsWith(`${i.label}:`));
      return { id: i.id, type: i.type, label: i.label, minute: i.min, fired: at(i.firedAt), status: i.status, acts_on: i.target, objective: GRADING[i.type].text, result: i.result, events: about.map(event) };
    }
  };

  /** Answer one tool call: { ok: true, content } (JSON text) or { ok: false, content } for an unknown tool. */
  function run(name, input) {
    const fn = TOOLS[name];
    if (!fn) return { ok: false, content: JSON.stringify({ error: `Unknown tool ${name}.` }) };
    const out = scrub(fn(input || {}));
    return { ok: !(out && out.error), content: JSON.stringify(out) };
  }

  // every number Claude can read (any run of digits, also inside FL340 or 03:01), and the counts it may
  // write as "N of M" / "N/M": requests answered, injects fired, objectives met or not met overall and per
  // competency, findings of a type out of all findings
  const all = JSON.stringify([overview, TOOLS.list_findings(), r.timeline, r.clearances, r.alerts, r.injects, r.injects.map(i => GRADING[i.type].text)]);
  const numbers = new Set((all.match(/\d+(?:\.\d+)?/g) || []).map(normNumber));
  const pairs = new Set(), pair = (n, m) => { if (m > 0 && n <= m) pairs.add(`${n}/${m}`); };
  const st = r.stats, graded = r.injects.filter(i => i.result && i.result.state !== 'pending');
  pair(st.reqAnswered, st.reqs); pair(st.injectsFired, st.injectsTotal);
  pair(graded.filter(i => i.result.state === 'met').length, graded.length); pair(graded.filter(i => i.result.state === 'not met').length, graded.length);
  for (const c of competencySummary(findings, r)) { pair(c.injectsMet, c.injectsMet + c.injectsNotMet); pair(c.injectsNotMet, c.injectsMet + c.injectsNotMet); }
  const byType = {};
  for (const f of findings) byType[f.type] = (byType[f.type] || 0) + 1;
  for (const n of Object.values(byType)) pair(n, findings.length);

  return { overview, run, numbers, pairs, ids, findingIds: new Set(findings.map(f => f.id)), findingCompetency: new Map(findings.map(f => [f.id, f.competency])), names, pseudonym };
}
