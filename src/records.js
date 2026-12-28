// Session records: what a finished session leaves for the history and the debrief. DOM-free like
// sim.js: built from a Sim, checked by validateRecord, stored by src/store.js, rendered by main.js.
import { exportScenario, validateScenarioFile } from './scenario.js';
import { TYPES, START_ASSUME, REPLAY_OPS } from './sim.js';
import { isViewEntry, VIEWS } from './views.js';
import { bandText } from './country.js';
import { fmtT } from './geo.js';
import { validateAiDebrief, validatePreviousDrafts, upgradeReview } from './ai-review-schema.js';

// Version 2 adds sectorBand, snapshots and remarks. Version 3 adds an id to every timeline event
// (E1, E2, ...), clearance (C1, ...) and inject (I1, ...), and the STCA alert log (alerts, S1, ...),
// so findings (src/findings.js) can point at what they rest on. Version 4 adds clearableAt to each
// alert: from when the trainee could clear either aircraft (the STCA response time counts from then).
// Older records still import and open: upgradeRecord fills those in (ids by position, no alerts: they
// were not recorded; clearableAt null: not recorded, so the response counts from the alert's start).
// Version 5 logs the traffic in the sector when the session starts, assumed then: a clearance entry
// "assumed at start" at 00:00 with by: 'system' (not a controller action), and startControl 'logged'.
// Older records get startControl 'not logged': which aircraft were assumed at the start is not known,
// only inferred (debrief-tools.js, controlOf).
// Version 6 adds aiDebrief: the AI debrief drafted in the app and the instructor's review of it
// (src/ai-review.js; null until one is drafted). Never the API key: only the fields validateAiDebrief
// knows are allowed. Older records get aiDebrief null. aiDebriefPrevious, when there, keeps the earlier
// drafts and failed attempts when the instructor drafts again: nothing is overwritten.
// Version 7 adds replay: what an exact replay needs besides the scenario (src/replay.js): the injects and
// wind as loaded (the session's edits change the scenario) and every action from REPLAY_OPS with its
// simulated second (sim.actions); and views: the trainee's view of the radar (src/views.js), UI data.
// Older records get replay null (they cannot be replayed: instructor actions were not kept) and views [].
export const SCHEMA_VERSION = 7;
/** Whether a clearance entry is a controller action, not a system entry (START_ASSUME). */
export const byTrainee = c => c.by !== 'system';
export const KIND = 'atc-session-record';
export const BUNDLE_KIND = 'atc-session-records';
export const NAME_MAX = 60;
export const REMARKS_MAX = 4000;
/**
 * Radar snapshots kept per session: one at each inject, each loss of separation and (version 6) each
 * STCA alert on the trainee's traffic when it starts, the first ones only; at most SNAPSHOT_STCA of them
 * STCA, so the alerts of a busy session do not crowd out the others. A version 6 snapshot may hold
 * marks: where each aircraft was in the picture ({ cs, x, y } in its pixels), to mark one when enlarged.
 */
export const SNAPSHOT_MAX = 24;
export const SNAPSHOT_STCA = 8;
export const SNAPSHOT_KINDS = ['inject', 'los', 'stca'];
/** Debrief statistics kept in a record (the ones the debrief shows). null where nothing was measured. */
export const STAT_KEYS = ['losCount', 'losSec', 'minSep', 'reqs', 'reqAnswered', 'reqMissed', 'avgResponse', 'selfDev', 'tsaInf', 'emgAckT', 'lateAssume', 'lateXfer', 'wrongXfl', 'cmds', 'injectsFired', 'injectsTotal'];
const NULLABLE = new Set(['minSep', 'avgResponse', 'emgAckT']);
export const CLEARANCE_RESULTS = ['ok', 'blocked', 'no reply', 'unable', 'say again'];
const RESULT_STATES = ['pending', 'met', 'not met'];
/** Id prefixes of the record's lists: timeline events, clearances, injects, STCA alerts. */
export const ID_PREFIX = { timeline: 'E', clearances: 'C', injects: 'I', alerts: 'S' };
const withIds = (list, p) => list.map((x, k) => ({ id: `${p}${k + 1}`, ...x }));
const r2 = v => (v === null ? null : Math.round(v * 100) / 100);

const name = s => String(s || '').trim().replace(/\s+/g, ' ').slice(0, NAME_MAX);

/**
 * The record of a session, from the Sim that ran it.
 * @param sim  a Sim with a loaded scenario (usually ended)
 * @param o    { country, trainee, instructor, savedAt (ISO, default now), id (default from savedAt and seed),
 *               snapshots ([{ t, kind, label, image (JPEG data URL), w, h, marks }]), remarks }
 */
export function buildRecord(sim, o) {
  const scn = sim.scenario, d = sim.debrief(), savedAt = o.savedAt || new Date().toISOString();
  const injects = d.injects.map(i => ({ min: i.min, type: i.type, label: i.label, target: i.target || null, status: i.status, firedAt: i.firedAt, objective: i.objective, result: i.result ? { state: i.result.state, t: i.result.t, reason: i.result.reason } : null }));
  return {
    schemaVersion: SCHEMA_VERSION, kind: KIND,
    id: o.id || `${savedAt}-${scn.seed}`, savedAt,
    trainee: name(o.trainee), instructor: name(o.instructor),
    country: o.country, sector: scn.sector, sectorName: sim.sector.name, seed: scn.seed,
    sectorBand: sim.sector.band ? bandText(sim.sector.band[0], sim.sector.band[1]) : null,
    completed: !!sim.ended, elapsedS: sim.t,
    scenario: exportScenario(scn, o.country),
    stats: Object.fromEntries(STAT_KEYS.map(k => [k, d[k] ?? null])),
    injects: withIds(injects, ID_PREFIX.injects),
    timeline: withIds(d.timeline.map(e => ({ t: e.t, text: e.text, cls: e.cls || '' })), ID_PREFIX.timeline),
    clearances: withIds(sim.clearances.map(c => ({ t: c.t, cs: c.cs, text: c.text, result: c.result, ...(c.by ? { by: c.by } : {}) })), ID_PREFIX.clearances),
    startControl: 'logged',
    aiDebrief: null,
    // an alert still open when the session ends gets end null
    alerts: withIds(sim.alerts.map(a => ({ a: a.a, b: a.b, t: a.t, predAt: a.predAt, losAt: a.losAt, end: a.end, minNM: r2(a.minNM), minFt: a.minFt === null ? null : Math.round(a.minFt), vminFt: a.vminFt, ours: a.ours, clearableAt: a.clearableAt })), ID_PREFIX.alerts),
    replay: { injects: sim.replayStart.injects.map(i => ({ ...i })), wind: JSON.parse(JSON.stringify(sim.replayStart.wind)), actions: JSON.parse(JSON.stringify(sim.actions)) },
    views: (o.views || []).slice(0, VIEWS.max).map(v => ({ t: v.t, cx: v.cx, cy: v.cy, hw: v.hw, hh: v.hh })),
    snapshots: (o.snapshots || []).slice(0, SNAPSHOT_MAX).map(s => ({ t: s.t, kind: s.kind, label: s.label, image: s.image, w: s.w, h: s.h, ...(s.marks ? { marks: s.marks.map(m => ({ cs: m.cs, x: m.x, y: m.y })) } : {}) })),
    remarks: String(o.remarks || '').slice(0, REMARKS_MAX)
  };
}

/**
 * An older record as the current version. Version 1 gets no layer band, no snapshots and no remarks;
 * version 2 gets ids by position and an empty alert log (STCA alerts were not recorded); version 3 gets
 * clearableAt null on each alert (not recorded); version 4 gets startControl 'not logged' (the assumes at
 * the start were not in the clearance log; no entry is invented for them). An upgraded record keeps the
 * version it was saved as in savedVersion. Others are returned as they are.
 */
export function upgradeRecord(j) {
  if (!j || j.kind !== KIND) return j;
  // the version it was saved as stays with it (savedVersion), even once stored upgraded: it says which
  // engine graded it (src/regrade.js)
  if (isNum(j.schemaVersion) && j.schemaVersion < SCHEMA_VERSION && j.savedVersion === undefined) j = { ...j, savedVersion: j.schemaVersion };
  if (j.schemaVersion === 1) j = { ...j, schemaVersion: 2, sectorBand: null, snapshots: [], remarks: '' };
  if (j.schemaVersion === 2) {
    const ids = (list, p) => (Array.isArray(list) ? withIds(list, p) : list);
    j = { ...j, schemaVersion: 3, timeline: ids(j.timeline, ID_PREFIX.timeline), clearances: ids(j.clearances, ID_PREFIX.clearances), injects: ids(j.injects, ID_PREFIX.injects), alerts: [] };
  }
  if (j.schemaVersion === 3) j = { ...j, schemaVersion: 4, alerts: Array.isArray(j.alerts) ? j.alerts.map(a => ({ ...a, clearableAt: null })) : j.alerts };
  if (j.schemaVersion === 4) j = { ...j, schemaVersion: 5, startControl: 'not logged' };
  if (j.schemaVersion === 5) j = { ...j, schemaVersion: 6, aiDebrief: null };
  if (j.schemaVersion === 6) j = { ...j, schemaVersion: 7, replay: null, views: [] };
  // a draft made before the edit history (upgradeReview)
  if (j.aiDebrief) { const a = upgradeReview(j.aiDebrief); if (a !== j.aiDebrief) j = { ...j, aiDebrief: a }; }
  if (Array.isArray(j.aiDebriefPrevious) && j.aiDebriefPrevious.some(x => upgradeReview(x) !== x)) j = { ...j, aiDebriefPrevious: j.aiDebriefPrevious.map(upgradeReview) };
  return j;
}

/** Debrief statistics as [label, value, level]: level 'a' (alert), 'w' (warning) or ''. Shared by the debrief and the PDF. */
export function statRows(d) {
  const rows = [
    ['Losses of separation', d.losCount, d.losCount ? 'a' : ''],
    ['Time below minima', fmtT(d.losSec), d.losSec ? 'a' : ''],
    ['Closest pair', d.minSep === null ? '—' : d.minSep.toFixed(1) + ' NM', d.minSep !== null && d.minSep < 5 ? 'a' : ''],
    ['Requests answered', `${d.reqAnswered}/${d.reqs}`, d.reqMissed ? 'w' : ''],
    ['Avg. response', d.avgResponse === null ? '—' : d.avgResponse + ' s', d.avgResponse !== null && d.avgResponse > 60 ? 'w' : ''],
    ['Weather self-deviations', d.selfDev, d.selfDev ? 'w' : ''],
    ['Military area infringements', d.tsaInf, d.tsaInf ? 'a' : ''],
    ['Late assumes', d.lateAssume, d.lateAssume ? 'w' : ''],
    ['Late transfers', d.lateXfer, d.lateXfer ? 'w' : ''],
    ['Wrong exit levels', d.wrongXfl, d.wrongXfl ? 'a' : ''],
    ['Clearances issued', d.cmds, '']
  ];
  if (d.injectsTotal !== undefined) rows.push(['Injects fired', `${d.injectsFired}/${d.injectsTotal}`, '']);
  return rows;
}

/** Objectives met and graded, and losses of separation: the line in the history list. */
export function summary(r) {
  const graded = r.injects.filter(i => i.result && i.result.state !== 'pending').length;
  const met = r.injects.filter(i => i.result && i.result.state === 'met').length;
  const los = r.stats.losCount;
  return {
    met, graded, los,
    text: `${graded ? `${met}/${graded} objectives met` : 'no graded injects'} · ${los ? `${los} loss${los > 1 ? 'es' : ''} of separation` : 'no loss of separation'}${r.completed ? '' : ' · ended early'}`
  };
}

/** The debrief view of a record: the shape Sim.debrief() returns. */
export const debriefOf = r => ({ ...r.stats, injects: r.injects, timeline: r.timeline });

/** Several records in one file (Export all). */
export const bundle = records => ({ schemaVersion: SCHEMA_VERSION, kind: BUNDLE_KIND, records });
/** Bundle versions Import reads: its records are checked one by one, and upgraded. */
const BUNDLE_VERSIONS = [2, 3, 4, 5, 6, 7];

const isNum = v => typeof v === 'number' && Number.isFinite(v);
const isStr = v => typeof v === 'string';

/**
 * Check a session record. Pure: `countries` maps a country code to its loaded data (loadCountry);
 * the embedded scenario must load, so Replay works. Returns { ok: true, record } or { ok: false, errors }.
 */
export function validateRecord(j, countries) {
  if (!j || typeof j !== 'object' || Array.isArray(j)) return { ok: false, errors: ['This is not a session record: expected a JSON object.'] };
  if (j.kind !== KIND) return { ok: false, errors: [`This is not a session record: kind is ${JSON.stringify(j.kind)}, expected "${KIND}".`] };
  j = upgradeRecord(j);
  if (j.schemaVersion !== SCHEMA_VERSION) return { ok: false, errors: [`Record schema version ${JSON.stringify(j.schemaVersion)} is not supported. This simulator reads schemaVersion 1 to ${SCHEMA_VERSION}.`] };
  const errors = [];
  if (!isStr(j.id) || !j.id) errors.push('id must be a non-empty string.');
  if (!isStr(j.savedAt) || Number.isNaN(Date.parse(j.savedAt))) errors.push(`savedAt must be a date and time, not ${JSON.stringify(j.savedAt)}.`);
  for (const k of ['trainee', 'instructor']) if (!isStr(j[k]) || j[k].length > NAME_MAX) errors.push(`${k} must be text of at most ${NAME_MAX} characters.`);
  if (!isStr(j.country) || !isStr(j.sector) || !isStr(j.sectorName)) errors.push('country, sector and sectorName must be text.');
  if (!Number.isInteger(j.seed)) errors.push(`seed must be a whole number, not ${JSON.stringify(j.seed)}.`);
  if (typeof j.completed !== 'boolean') errors.push('completed must be true or false.');
  if (!isNum(j.elapsedS) || j.elapsedS < 0) errors.push('elapsedS must be a number of seconds.');

  const s = validateScenarioFile(j.scenario, countries);
  if (!s.ok) errors.push(...s.errors.map(e => `Scenario: ${e}`));
  else if (j.scenario.country !== j.country || j.scenario.sector !== j.sector || j.scenario.seed !== j.seed) errors.push('Scenario: its country, sector and seed must match the record.');

  if (!j.stats || typeof j.stats !== 'object') errors.push('stats must be an object.');
  else for (const k of STAT_KEYS) if (!(isNum(j.stats[k]) || (NULLABLE.has(k) && j.stats[k] === null))) errors.push(`stats.${k} must be a number${NULLABLE.has(k) ? ' or null' : ''}.`);

  if (!Array.isArray(j.injects)) errors.push('injects must be a list.');
  else j.injects.forEach((i, k) => {
    const n = `Inject ${k + 1}`;
    if (!i || !TYPES[i.type]) { errors.push(`${n}: unknown type ${JSON.stringify(i && i.type)}.`); return; }
    if (!Number.isInteger(i.min)) errors.push(`${n}: min must be a whole number.`);
    if (!['pending', 'fired'].includes(i.status)) errors.push(`${n}: status must be pending or fired.`);
    if (i.firedAt !== null && !isNum(i.firedAt)) errors.push(`${n}: firedAt must be a number or null.`);
    const r = i.result;
    if (r !== null && (!r || !RESULT_STATES.includes(r.state) || !(r.t === null || isNum(r.t)) || !isStr(r.reason))) errors.push(`${n}: result must be null or { state: ${RESULT_STATES.join(' | ')}, t, reason }.`);
  });
  if (!Array.isArray(j.timeline) || j.timeline.some(e => !e || !isNum(e.t) || !isStr(e.text) || !isStr(e.cls))) errors.push('timeline must be a list of { id, t, text, cls }.');
  if (!Array.isArray(j.clearances) || j.clearances.some(c => !c || !isNum(c.t) || !isStr(c.cs) || !isStr(c.text) || !CLEARANCE_RESULTS.includes(c.result))) errors.push(`clearances must be a list of { id, t, cs, text, result: ${CLEARANCE_RESULTS.join(' | ')} }.`);
  else j.clearances.forEach((c, k) => {
    if (c.by !== undefined && !(c.by === 'system' && c.text === START_ASSUME && c.result === 'ok')) errors.push(`clearances ${k + 1}: by is only 'system', for "${START_ASSUME}" (ok).`);
    if (c.by === undefined && c.text === START_ASSUME) errors.push(`clearances ${k + 1}: "${START_ASSUME}" is a system entry (by: 'system').`);
  });
  if (!['logged', 'not logged'].includes(j.startControl)) errors.push("startControl must be 'logged' or 'not logged'.");
  if (j.aiDebrief === undefined) errors.push('aiDebrief must be null or the AI debrief review.');
  else errors.push(...validateAiDebrief(j.aiDebrief));
  errors.push(...validatePreviousDrafts(j.aiDebriefPrevious));
  if (j.savedVersion !== undefined && !(Number.isInteger(j.savedVersion) && j.savedVersion >= 1 && j.savedVersion < SCHEMA_VERSION)) errors.push(`savedVersion, when there, must be the version the record was saved as, 1 to ${SCHEMA_VERSION - 1}.`);
  const num = v => v === null || isNum(v);
  if (!Array.isArray(j.alerts) || j.alerts.some(a => !a || !isStr(a.a) || !isStr(a.b) || !isNum(a.t) || ![a.predAt, a.losAt, a.end, a.minNM, a.minFt, a.clearableAt].every(num) || !isNum(a.vminFt) || typeof a.ours !== 'boolean')) errors.push('alerts must be a list of { id, a, b, t, predAt, losAt, end, minNM, minFt, vminFt, ours, clearableAt }.');
  // every id: its list's prefix and a number, used once in the record
  const used = new Set();
  for (const [list, p] of Object.entries(ID_PREFIX)) if (Array.isArray(j[list])) j[list].forEach((x, k) => {
    const id = x && x.id;
    if (!isStr(id) || !new RegExp(`^${p}[1-9]\\d*$`).test(id)) errors.push(`${list} ${k + 1}: id must be ${p} and a number, not ${JSON.stringify(id)}.`);
    else if (used.has(id)) errors.push(`${list} ${k + 1}: id ${id} is used twice.`);
    else used.add(id);
  });
  errors.push(...replayErrors(j.replay));
  if (!Array.isArray(j.views) || j.views.length > VIEWS.max || !j.views.every(isViewEntry) || j.views.some((v, k) => k && v.t <= j.views[k - 1].t)) errors.push(`views must be a list of at most ${VIEWS.max} { t, cx, cy, hw, hh }, in time order, one per second at most.`);
  if (!(j.sectorBand === null || isStr(j.sectorBand))) errors.push('sectorBand must be text or null.');
  if (!isStr(j.remarks) || j.remarks.length > REMARKS_MAX) errors.push(`remarks must be text of at most ${REMARKS_MAX} characters.`);
  if (!Array.isArray(j.snapshots) || j.snapshots.length > SNAPSHOT_MAX) errors.push(`snapshots must be a list of at most ${SNAPSHOT_MAX}.`);
  else j.snapshots.forEach((s, k) => {
    if (!s || !isNum(s.t) || !SNAPSHOT_KINDS.includes(s.kind) || !isStr(s.label) || !isNum(s.w) || !isNum(s.h) || s.w <= 0 || s.h <= 0 || !isStr(s.image) || !/^data:image\/jpeg;base64,[A-Za-z0-9+/]+=*$/.test(s.image))
      errors.push(`Snapshot ${k + 1} must be { t, kind: ${SNAPSHOT_KINDS.join(' | ')}, label, image: a JPEG data URL, w, h }.`);
    else if (s.marks !== undefined && (!Array.isArray(s.marks) || !s.marks.every(m => m && isStr(m.cs) && isNum(m.x) && isNum(m.y) && Object.keys(m).length === 3))) errors.push(`Snapshot ${k + 1}: marks must be a list of { cs, x, y }.`);
  });
  if (Array.isArray(j.snapshots) && j.snapshots.filter(s => s && s.kind === 'stca').length > SNAPSHOT_STCA) errors.push(`At most ${SNAPSHOT_STCA} snapshots are STCA alerts.`);
  return errors.length ? { ok: false, errors } : { ok: true, record: j };
}

/** The replay field: null, or the injects and wind as loaded and the actions, in time order. */
function replayErrors(rp) {
  if (rp === null) return [];
  if (!rp || typeof rp !== 'object' || Array.isArray(rp)) return ['replay must be null or { injects, wind, actions }.'];
  const errors = [];
  if (!Array.isArray(rp.injects) || !rp.injects.every(i => i && TYPES[i.type] && Number.isInteger(i.min) && isStr(i.text))) errors.push('replay.injects must be a list of { min, type, text }.');
  if (!Array.isArray(rp.wind)) errors.push('replay.wind must be a list.');
  if (!Array.isArray(rp.actions)) return [...errors, 'replay.actions must be a list.'];
  rp.actions.forEach((a, k) => {
    if (!a || !Number.isInteger(a.t) || a.t < 0 || !REPLAY_OPS.includes(a.op) || !Array.isArray(a.args) || Object.keys(a).length !== 3) errors.push(`replay.actions ${k + 1} must be { t, op: one of the replayable actions, args: a list }.`);
    else if (k && rp.actions[k - 1] && a.t < rp.actions[k - 1].t) errors.push(`replay.actions ${k + 1}: actions must be in time order.`);
  });
  return errors;
}

/**
 * Records from an imported file: one record, or a bundle from Export all. Each record is checked
 * on its own, so one bad record does not block the others.
 * Returns { records: [valid], errors: [lines] }.
 */
export function readImport(j, countries) {
  if (j && j.kind === BUNDLE_KIND) {
    if (!BUNDLE_VERSIONS.includes(j.schemaVersion) || !Array.isArray(j.records)) return { records: [], errors: [`This records file is not supported: expected schemaVersion ${BUNDLE_VERSIONS.join(' or ')} and a list of records.`] };
    const records = [], errors = [];
    j.records.forEach((r, k) => {
      const v = validateRecord(r, countries);
      if (v.ok) records.push(v.record); else errors.push(...v.errors.map(e => `Record ${k + 1}: ${e}`));
    });
    return { records, errors };
  }
  const v = validateRecord(j, countries);
  return v.ok ? { records: [v.record], errors: [] } : { records: [], errors: v.errors };
}

/** File name for an exported record, e.g. session-ro-arg-4127-2026-11-10-1432.json. */
/** File name for a record's PDF debrief: <date>_<trainee>_<sector>.pdf, e.g. 2026-11-10_Ana-Pop_ARG.pdf. */
export function pdfFileName(r) {
  const safe = s => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^A-Za-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  return `${r.savedAt.slice(0, 10)}_${safe(r.trainee) || 'no-trainee'}_${safe(r.sector) || 'sector'}.pdf`;
}

export const recordFileName = r => `session-${r.country}-${r.sector}-${r.seed}-${r.savedAt.slice(0, 16).replace('T', '-').replace(':', '')}.json`.toLowerCase();
