import { describe, it, expect } from 'vitest';
import RO from '../../data/RO/index.js';
import { loadCountry } from '../../src/country.js';
import { Sim } from '../../src/sim.js';
import { buildLocalScenario, exportScenario, validateScenarioFile } from '../../src/scenario.js';
import { SCHEMA_VERSION, KIND, NAME_MAX, STAT_KEYS, SNAPSHOT_MAX, REMARKS_MAX, buildRecord, validateRecord, readImport, summary, debriefOf, bundle, recordFileName, pdfFileName, upgradeRecord, statRows, byTrainee } from '../../src/records.js';
import { openRecords } from '../../src/store.js';

const C = loadCountry(RO), countries = { RO: C };
const run = (sim, s) => { for (let i = 0; i < s; i++) sim.step(); };
const free = sim => { for (let i = 0; i < 30 && sim.freqBusy(); i++) sim.step(); };
const SAVED = '2026-11-10T14:32:05.000Z';

/** A whole 20-minute session with a level bust and some clearances, ended. */
function finished() {
  const scn = buildLocalScenario(C, { sector: 'ARG', difficulty: 'intermediate', duration: 20, seed: 4127, objective: 'Records test.' });
  scn.injects = [{ min: 2, type: 'LEVEL_BUST', text: '' }];
  const sim = new Sim(C); sim.load(scn);
  run(sim, 30);
  const a = sim.ac.find(x => x.ctl === 'ass');
  expect(sim.clearLevel(a.id, a.cfl - 20).ok).toBe(true);
  expect(sim.turn(a.id, 90)).toMatchObject({ ok: false }); // the frequency is still busy with the readback
  free(sim);
  while (!sim.ended) sim.step();
  return { sim, a };
}
const base = (() => { const { sim, a } = finished(); return { sim, a, rec: buildRecord(sim, { country: 'RO', trainee: '  Ana   Pop ', instructor: 'I. Ionescu', savedAt: SAVED }) }; })();
const copy = () => structuredClone(base.rec);
/** A record as version 4 wrote it: no system entries for the traffic assumed at the start, ids renumbered. */
const v4Of = r => {
  const { startControl, aiDebrief, ...rest } = r;
  return { ...rest, schemaVersion: 4, clearances: r.clearances.filter(byTrainee).map((c, k) => ({ ...c, id: `C${k + 1}` })) };
};
/** A record as version 2 wrote it: no ids, no alert log. */
const v2Of = r => {
  const strip = list => list.map(({ id, ...x }) => x);
  const { alerts, ...rest } = v4Of(r);
  return { ...rest, schemaVersion: 2, timeline: strip(r.timeline), clearances: strip(r.clearances), injects: strip(r.injects) };
};

describe('building a session record', () => {
  it('carries the scenario file, seed, country and sector, names and the session state', () => {
    const r = base.rec;
    expect(r).toMatchObject({ schemaVersion: SCHEMA_VERSION, kind: KIND, id: `${SAVED}-4127`, savedAt: SAVED, trainee: 'Ana Pop', instructor: 'I. Ionescu', country: 'RO', sector: 'ARG', sectorName: 'ARGES', seed: 4127, completed: true, elapsedS: 1200 });
    expect(r.scenario).toEqual(exportScenario(base.sim.scenario, 'RO'));
  });
  it('keeps the debrief stats, per-inject results and the timeline as the debrief shows them', () => {
    const r = base.rec, d = base.sim.debrief();
    expect(Object.keys(r.stats)).toEqual(STAT_KEYS);
    for (const k of STAT_KEYS) expect(r.stats[k], k).toEqual(d[k] ?? null);
    expect(r.injects).toHaveLength(1);
    expect(r.injects[0]).toMatchObject({ type: 'LEVEL_BUST', status: 'fired', result: { state: expect.stringMatching(/^(met|not met)$/) } });
    expect(r.timeline.map(({ id, ...e }) => e)).toEqual(d.timeline);
    expect(r.timeline.map(e => e.id)).toEqual(d.timeline.map((e, k) => `E${k + 1}`));
    expect(debriefOf(r)).toMatchObject({ losCount: d.losCount, cmds: d.cmds, injects: r.injects, timeline: r.timeline });
  });
  it('keeps the whole clearance log with how each transmission ended (the on-screen log is trimmed)', () => {
    const { a, rec } = base, own = rec.clearances.filter(byTrainee);
    expect(own[0]).toMatchObject({ cs: a.cs, text: expect.stringMatching(/^descend FL/), result: 'ok' });
    expect(own[1]).toMatchObject({ cs: a.cs, text: 'turn heading 090', result: 'blocked' });
    expect(own.length).toBeGreaterThanOrEqual(2);
    expect(rec.stats.cmds).toBe(own.filter(c => c.result === 'ok' && !/^(assume|emergency|acknowledged|military)/.test(c.text)).length);
  });
  it('version 5: the traffic in the sector at the start is in the clearance log, assumed at 00:00 by the system, before any action', () => {
    const { sim, rec } = base, sys = rec.clearances.filter(c => !byTrainee(c));
    expect(rec.startControl).toBe('logged');
    expect(sys.length).toBeGreaterThan(0);
    expect(sys.every(c => c.t === 0 && c.text === 'assumed at start' && c.result === 'ok' && c.by === 'system')).toBe(true);
    expect(rec.clearances.slice(0, sys.length)).toEqual(sys); // C1 to Cn
    // exactly the flights assumed when the same scenario is loaded
    const fresh = new Sim(C); fresh.load(buildLocalScenario(C, { sector: 'ARG', difficulty: 'intermediate', duration: 20, seed: 4127, objective: 'Records test.' }));
    expect(sys.map(c => c.cs)).toEqual(fresh.ac.filter(x => x.ctl === 'ass').map(x => x.cs));
    expect(rec.stats.cmds).toBe(sim.stats.cmds); // not commands
  });
  it('version 5: a system entry is only "assumed at start", and "assumed at start" only a system entry', () => {
    const r = copy(), k = r.clearances.findIndex(c => c.by === 'system');
    r.clearances[k] = { ...r.clearances[k], text: 'climb FL300' };
    const n = r.clearances.findIndex(c => byTrainee(c)); r.clearances[n] = { ...r.clearances[n], text: 'assumed at start' };
    delete r.startControl;
    expect(validateRecord(r, countries).errors).toEqual([
      `clearances ${k + 1}: by is only 'system', for "assumed at start" (ok).`, `clearances ${n + 1}: "assumed at start" is a system entry (by: 'system').`, "startControl must be 'logged' or 'not logged'."]);
  });
  it('a version 4 record opens with startControl "not logged" and no entry invented', () => {
    const v4 = v4Of(copy()), v = validateRecord(v4, countries);
    expect(v.ok).toBe(true);
    expect(v.record).toEqual({ ...v4, schemaVersion: SCHEMA_VERSION, startControl: 'not logged', aiDebrief: null, replay: null, views: [], savedVersion: 4 });
    // stored upgraded (Import keeps what validateRecord returns), it still says what it was saved as
    expect(validateRecord(v.record, countries).record.savedVersion).toBe(4);
    expect(validateRecord({ ...v.record, savedVersion: SCHEMA_VERSION }, countries).errors).toEqual([`savedVersion, when there, must be the version the record was saved as, 1 to ${SCHEMA_VERSION - 1}.`]);
    expect(copy().savedVersion).toBeUndefined(); // a record saved now has none
    expect(v.record.clearances.every(byTrainee)).toBe(true);
  });
  it('records a radio failure and the routine actions', () => {
    const sim = new Sim(C);
    sim.load(buildLocalScenario(C, { sector: 'ARG', difficulty: 'intermediate', duration: 20, seed: 9, objective: 'x' }));
    run(sim, 5);
    const a = sim.ac.find(x => x.ctl === 'ass');
    a.rcf = sim.t + 600;
    sim.clearLevel(a.id, 300);
    const b = sim.ac.find(x => x.ctl === 'ass' && x !== a);
    sim.transfer(b.id);
    const own = sim.clearances.filter(byTrainee);
    expect(own.map(c => [c.cs, c.result])).toEqual([[a.cs, 'no reply'], [b.cs, 'ok']]);
    expect(own[1].text).toMatch(/^transfer at FL\d{3}$/);
  });
  it('names are trimmed and cut to NAME_MAX; missing names are empty', () => {
    const r = buildRecord(base.sim, { country: 'RO', trainee: 'x'.repeat(100), savedAt: SAVED, id: 'r1' });
    expect([r.trainee.length, r.instructor, r.id]).toEqual([NAME_MAX, '', 'r1']);
    expect(buildRecord(base.sim, { country: 'RO' }).savedAt).toMatch(/^\d{4}-\d\d-\d\dT/);
  });
  it('a session ended early is marked so', () => {
    const sim = new Sim(C);
    sim.load(buildLocalScenario(C, { sector: 'ARG', difficulty: 'foundational', duration: 20, seed: 3, objective: 'x' }));
    run(sim, 60);
    const r = buildRecord(sim, { country: 'RO', savedAt: SAVED });
    expect([r.completed, r.elapsedS]).toEqual([false, 60]);
    expect(summary(r).text).toMatch(/ended early$/);
  });
});

describe('summary and file names', () => {
  it('objectives met out of graded, and losses of separation', () => {
    const r = copy();
    r.injects = [{ ...r.injects[0], result: { state: 'met', t: 40, reason: 'x' } }, { ...r.injects[0], result: { state: 'not met', t: null, reason: 'y' } }, { ...r.injects[0], result: null }];
    r.stats.losCount = 2;
    expect(summary(r)).toEqual({ met: 1, graded: 2, los: 2, text: '1/2 objectives met · 2 losses of separation' });
    r.injects = []; r.stats.losCount = 0;
    expect(summary(r).text).toBe('no graded injects · no loss of separation');
  });
  it('file name from country, sector, seed and save time', () => {
    expect(recordFileName(base.rec)).toBe('session-ro-arg-4127-2026-11-10-1432.json');
  });
  it('PDF file name: <date>_<trainee>_<sector>.pdf, letters without accents, no spaces', () => {
    expect(pdfFileName(base.rec)).toBe('2026-11-10_Ana-Pop_ARG.pdf');
    expect(pdfFileName({ ...copy(), trainee: 'Ștefan Ăla / Țoc', sector: 'KOM2' })).toBe('2026-11-10_Stefan-Ala-Toc_KOM2.pdf');
    expect(pdfFileName({ ...copy(), trainee: '' })).toBe('2026-11-10_no-trainee_ARG.pdf');
  });
  it('stat rows for the debrief and the PDF, with alert and warning levels', () => {
    const rows = statRows(debriefOf(base.rec));
    expect(rows.map(r => r[0])).toEqual(['Losses of separation', 'Time below minima', 'Closest pair', 'Requests answered', 'Avg. response', 'Weather self-deviations', 'Military area infringements', 'Late assumes', 'Late transfers', 'Wrong exit levels', 'Clearances issued', 'Injects fired']);
    expect(statRows({ ...base.rec.stats, losCount: 1, minSep: 2.04, avgResponse: 75 }).filter(r => r[2]).map(r => r[0])).toEqual(expect.arrayContaining(['Losses of separation', 'Closest pair', 'Avg. response']));
    expect(statRows({ ...base.rec.stats, injectsTotal: undefined })).toHaveLength(11);
  });
});

describe('validating a record', () => {
  it('a built record is valid, also after a JSON round trip', () => {
    expect(validateRecord(base.rec, countries)).toEqual({ ok: true, record: base.rec });
    expect(validateRecord(JSON.parse(JSON.stringify(base.rec)), countries).ok).toBe(true);
  });
  it('rejects what is not a record, another kind, or another schema version', () => {
    expect(validateRecord([], countries).errors).toEqual(['This is not a session record: expected a JSON object.']);
    expect(validateRecord(base.rec.scenario, countries).errors[0]).toMatch(/This is not a session record: kind is undefined/);
    expect(validateRecord({ ...copy(), schemaVersion: SCHEMA_VERSION + 1 }, countries).errors).toEqual([`Record schema version ${SCHEMA_VERSION + 1} is not supported. This simulator reads schemaVersion 1 to ${SCHEMA_VERSION}.`]);
  });
  it('lists every problem in plain words', () => {
    const r = copy();
    Object.assign(r, { id: '', savedAt: 'yesterday', trainee: 'x'.repeat(NAME_MAX + 1), seed: 1.5, completed: 'yes', elapsedS: -1 });
    r.stats.losCount = '0'; r.stats.minSep = undefined;
    r.injects = [{ type: 'ENGINE_FIRE' }, { ...base.rec.injects[0], status: 'done', min: 'x', firedAt: 'x', result: { state: 'passed', t: 1, reason: '' } }];
    r.timeline = [{ t: 'x' }];
    r.clearances = [{ t: 1, cs: 'A', text: 'b', result: 'maybe' }];
    const e = validateRecord(r, countries).errors;
    for (const m of [/^id must be/, /^savedAt must be a date and time, not "yesterday"/, /^trainee must be text of at most 60/, /^seed must be a whole number/, /^completed must be true or false/, /^elapsedS must be/,
      /^stats.losCount must be a number\.$/, /^stats.minSep must be a number or null/, /^Inject 1: unknown type "ENGINE_FIRE"/, /^Inject 2: min must be/, /^Inject 2: status must be/, /^Inject 2: firedAt must be/, /^Inject 2: result must be null or/,
      /^timeline must be a list/, /^clearances must be a list of .*result: ok \| blocked/]) expect(e.some(x => m.test(x)), String(m)).toBe(true);
  });
  it('the embedded scenario must load (so Replay works) and match the record', () => {
    expect(validateRecord({ ...copy(), scenario: { ...base.rec.scenario, sector: 'ZZZ' } }, countries).errors.join('\n')).toMatch(/^Scenario: Unknown sector "ZZZ"/);
    expect(validateRecord({ ...copy(), seed: 1 }, countries).errors).toEqual(['Scenario: its country, sector and seed must match the record.']);
    expect(validateRecord(copy(), {}).errors[0]).toMatch(/^Scenario: Unknown country "RO"/);
    expect(validateRecord({ ...copy(), stats: null }, countries).errors).toContain('stats must be an object.');
    expect(validateRecord({ ...copy(), injects: 'none' }, countries).errors).toContain('injects must be a list.');
    expect(validateRecord({ ...copy(), country: 1 }, countries).errors).toContain('country, sector and sectorName must be text.');
  });
  it('Replay: the record\'s scenario reproduces the same traffic', () => {
    const v = validateScenarioFile(JSON.parse(JSON.stringify(base.rec.scenario)), countries);
    expect(v.ok).toBe(true);
    const s1 = new Sim(C), s2 = new Sim(C);
    s1.load(buildLocalScenario(C, { sector: 'ARG', difficulty: 'intermediate', duration: 20, seed: 4127, objective: 'Records test.' }));
    s1.scenario.injects = []; s2.load(v.scenario); s2.scenario.injects = [];
    run(s1, 300); run(s2, 300);
    expect(s2.ac.map(a => [a.cs, a.x.toFixed(4), a.fl.toFixed(2)])).toEqual(s1.ac.map(a => [a.cs, a.x.toFixed(4), a.fl.toFixed(2)]));
  });
});

describe('importing', () => {
  it('one record, or a bundle from Export all with each record checked on its own', () => {
    expect(readImport(base.rec, countries)).toEqual({ records: [base.rec], errors: [] });
    const bad = { ...copy(), seed: 'x' };
    const r = readImport(JSON.parse(JSON.stringify(bundle([base.rec, bad]))), countries);
    expect(r.records).toHaveLength(1);
    expect(r.errors.every(e => e.startsWith('Record 2: '))).toBe(true);
  });
  it('rejects an unsupported bundle, or a file that is no record', () => {
    expect(readImport({ kind: 'atc-session-records', schemaVersion: 9, records: [] }, countries).errors[0]).toMatch(/This records file is not supported/);
    expect(readImport({ hello: 1 }, countries)).toEqual({ records: [], errors: [expect.stringMatching(/This is not a session record/)] });
  });
});

describe('storage unavailable', () => {
  it('without IndexedDB: a memory store that says why; save, list, get and delete still work', async () => {
    const s = await openRecords(null);
    expect(s.available).toBe(false);
    expect(s.reason).toMatch(/no IndexedDB/);
    await s.put({ ...copy(), id: 'a', savedAt: '2026-01-01T00:00:00Z' });
    await s.put({ ...copy(), id: 'b', savedAt: '2026-02-01T00:00:00Z' });
    expect((await s.list()).map(r => r.id)).toEqual(['b', 'a']); // newest first
    expect((await s.get('a')).id).toBe('a');
    await s.remove('a');
    expect([await s.get('a'), (await s.list()).length]).toEqual([null, 1]);
  });
  it('when the browser refuses to open the database (private mode)', async () => {
    const idb = { open: () => { const r = {}; setTimeout(() => { r.error = { name: 'SecurityError' }; r.onerror(); }); return r; } };
    const s = await openRecords(idb);
    expect(s.available).toBe(false);
    expect(s.reason).toMatch(/refused storage \(SecurityError\)/);
  });
});

describe('version 2: layer band, radar snapshots and remarks', () => {
  const JPEG = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQ==';
  const snap = (o = {}) => ({ t: 120, kind: 'inject', label: 'Level bust · ROT1 fired', image: JPEG, w: 800, h: 500, ...o });

  it('the record keeps snapshots (at most SNAPSHOT_MAX), remarks (cut to REMARKS_MAX) and the band of a layer', () => {
    const r = buildRecord(base.sim, { country: 'RO', savedAt: SAVED, snapshots: Array.from({ length: SNAPSHOT_MAX + 3 }, (_, i) => snap({ t: i })), remarks: 'x'.repeat(REMARKS_MAX + 9) });
    expect([r.schemaVersion, r.snapshots.length, r.remarks.length, r.sectorBand]).toEqual([SCHEMA_VERSION, SNAPSHOT_MAX, REMARKS_MAX, null]);
    expect(validateRecord(r, countries).ok).toBe(true);
    const sim = new Sim(C);
    sim.load(buildLocalScenario(C, { sector: 'KOM2', difficulty: 'foundational', duration: 20, seed: 5, objective: 'x' }));
    expect(buildRecord(sim, { country: 'RO', savedAt: SAVED })).toMatchObject({ sectorName: 'KOMAN 2', sectorBand: 'FL245-FL660', snapshots: [], remarks: '' });
  });
  it('a version 1 record still imports and opens: no band, no snapshots, no remarks', () => {
    const v1 = v2Of(copy()); v1.schemaVersion = 1; delete v1.sectorBand; delete v1.snapshots; delete v1.remarks;
    const v = validateRecord(v1, countries);
    expect(v.ok).toBe(true);
    expect(v.record).toMatchObject({ schemaVersion: SCHEMA_VERSION, sectorBand: null, snapshots: [], remarks: '', alerts: [], startControl: 'not logged', aiDebrief: null });
    expect(readImport(bundle([v1]), countries).records[0].schemaVersion).toBe(SCHEMA_VERSION);
    expect(upgradeRecord(base.rec)).toBe(base.rec);
  });
  it('rejects a bad snapshot, too many snapshots, or remarks that are not text', () => {
    const e = rec => validateRecord(rec, countries).errors || [];
    expect(e({ ...copy(), snapshots: [snap({ image: 'data:image/png;base64,AAAA' })] })).toEqual([expect.stringMatching(/^Snapshot 1 must be .*a JPEG data URL/)]);
    expect(e({ ...copy(), snapshots: [snap({ kind: 'other' })] })[0]).toMatch(/^Snapshot 1/);
    expect(e({ ...copy(), snapshots: [snap({ w: 0 })] })[0]).toMatch(/^Snapshot 1/);
    expect(e({ ...copy(), snapshots: Array(SNAPSHOT_MAX + 1).fill(snap()) })).toEqual([`snapshots must be a list of at most ${SNAPSHOT_MAX}.`]);
    expect(e({ ...copy(), remarks: null })).toEqual([`remarks must be text of at most ${REMARKS_MAX} characters.`]);
    expect(e({ ...copy(), sectorBand: 245 })).toEqual(['sectorBand must be text or null.']);
  });
});

describe('version 3: ids and the STCA alert log', () => {
  it('every timeline event, clearance and inject has an id, by position', () => {
    const r = base.rec;
    expect(r.timeline.map(e => e.id)).toEqual(r.timeline.map((e, k) => `E${k + 1}`));
    expect(r.clearances.map(c => c.id)).toEqual(r.clearances.map((c, k) => `C${k + 1}`));
    expect(r.injects.map(i => i.id)).toEqual(['I1']);
    expect(Object.keys(r.clearances[0])[0]).toBe('id');
  });
  it('the alert log: one alert per STCA episode, with the loss of separation and the closest distance', () => {
    const r = base.rec;
    expect(r.alerts.length).toBeGreaterThan(0);
    r.alerts.forEach((a, k) => {
      expect(a.id).toBe(`S${k + 1}`);
      expect(a.predAt === null || a.predAt >= a.t).toBe(true);
      expect(a.end === null || a.end > a.t).toBe(true);
      if (a.losAt !== null) { expect(a.minNM).toBeLessThan(5); expect(a.minFt).toBeLessThan(a.vminFt); }
      else expect([a.minNM, a.minFt]).toEqual([null, null]);
    });
    // every loss of separation on the timeline has its alert, same pair, same second
    for (const e of r.timeline.filter(e => /^Loss of separation /.test(e.text))) {
      const [x, y] = e.text.replace('Loss of separation ', '').split(' / ');
      expect(r.alerts.some(a => a.losAt === e.t && [a.a, a.b].sort().join() === [x, y].sort().join()), e.text).toBe(true);
    }
  });
  it('the alert log only records: the same session with and without it has the same traffic', () => {
    const scn = buildLocalScenario(C, { sector: 'ARG', difficulty: 'advanced', duration: 20, seed: 4127, objective: 'x' });
    const a = new Sim(C), b = new Sim(C);
    b.logAlerts = () => {}; // nothing kept
    a.load(structuredClone(scn)); b.load(structuredClone(scn));
    while (!a.ended) { a.step(); b.step(); }
    expect(a.alerts.length).toBeGreaterThan(0);
    expect(b.alerts).toEqual([]);
    expect(a.ac.map(x => [x.cs, x.x, x.y, x.fl])).toEqual(b.ac.map(x => [x.cs, x.x, x.y, x.fl]));
    expect(a.debrief()).toEqual(b.debrief());
  });
  it('a version 2 record opens as the current version: ids by position, no alerts', () => {
    const v2 = v2Of(copy()), v = validateRecord(v2, countries);
    expect(v.ok).toBe(true);
    expect(v.record.timeline).toEqual(base.rec.timeline);
    expect(v.record.clearances).toEqual(base.rec.clearances);
    expect(v.record.injects).toEqual(base.rec.injects);
    expect(v.record.alerts).toEqual([]);
    expect(readImport({ schemaVersion: 2, kind: 'atc-session-records', records: [v2] }, countries).records).toHaveLength(1);
  });
  it('ids must have the list\'s prefix and be used once; alerts must have their fields', () => {
    const r = copy();
    r.timeline[0].id = 'C1'; r.clearances[1].id = r.clearances[0].id; r.injects[0].id = undefined; r.alerts[0].ours = 'yes';
    expect(validateRecord(r, countries).errors).toEqual([
      'alerts must be a list of { id, a, b, t, predAt, losAt, end, minNM, minFt, vminFt, ours, clearableAt }.',
      'timeline 1: id must be E and a number, not "C1".',
      'clearances 2: id C1 is used twice.',
      'injects 1: id must be I and a number, not undefined.'
    ]);
  });
});

describe('version 4: from when the trainee could clear the aircraft of an alert', () => {
  it('each alert on our traffic has clearableAt, at or after its start; other alerts have none', () => {
    const r = base.rec;
    expect(r.schemaVersion).toBe(SCHEMA_VERSION);
    for (const a of r.alerts) {
      if (a.ours) { expect(a.clearableAt, a.id).not.toBeNull(); expect(a.clearableAt).toBeGreaterThanOrEqual(a.t); }
      else expect(a.clearableAt, a.id).toBeNull();
    }
  });
  it('an alert that starts before either aircraft is on our frequency: clearableAt is when one of them is', () => {
    const sim = new Sim(C);
    sim.load(buildLocalScenario(C, { sector: 'ARG', difficulty: 'foundational', duration: 20, seed: 4127, objective: 'x' }));
    // two flights 20 NM apart, head on at FL350, neither on our frequency
    const mk = (cs, x, hdgTo) => { const a = sim.initKinematics(sim.makeAircraft({ cs, type: 'A320', x, y: -250, fl: 350, cfl: 350, sfl: 350, route: [{ id: 'P', xy: [hdgTo, -250] }], entry: 'X', exit: 'Y' })); sim.ac.push(a); return a; };
    const a = mk('AAA1', -300, 300); mk('BBB2', -280, -400);
    for (let i = 0; i < 5; i++) sim.step();
    const al = sim.alerts.find(x => x.a === 'AAA1' || x.b === 'AAA1');
    expect(al).toMatchObject({ ours: false, clearableAt: null });
    a.ctl = 'pend'; // transferred to us during the alert
    sim.step();
    expect(al.ours).toBe(true);
    expect(al.clearableAt).toBe(sim.t);
    expect(al.clearableAt).toBeGreaterThan(al.t);
  });
  it('a version 3 record opens with clearableAt null on every alert (not recorded)', () => {
    const v3 = { ...v4Of(copy()), schemaVersion: 3, alerts: copy().alerts.map(({ clearableAt, ...a }) => a) };
    const v = validateRecord(v3, countries);
    expect(v.ok).toBe(true);
    expect(v.record.schemaVersion).toBe(SCHEMA_VERSION);
    expect(v.record.alerts.every(a => a.clearableAt === null)).toBe(true);
    expect(readImport({ schemaVersion: 3, kind: 'atc-session-records', records: [v3] }, countries).records).toHaveLength(1);
  });
});

