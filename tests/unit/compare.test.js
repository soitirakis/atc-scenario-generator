import { describe, it, expect } from 'vitest';
import RO from '../../data/RO/index.js';
import { loadCountry } from '../../src/country.js';
import { Sim } from '../../src/sim.js';
import { buildLocalScenario } from '../../src/scenario.js';
import { buildRecord, validateRecord } from '../../src/records.js';
import { Replay } from '../../src/replay.js';
import { scenarioKey, sameScenario, sampleRun, sharedItems, clearanceKind, actionWords, offLine, closestOf, resolutionOf, compareRuns, resolutionText, trailsOf, runsOfScenario, referenceStore, pairKey, COMPARE, REFERENCE_ITEM } from '../../src/compare.js';
import { controller } from '../../scripts/eval-controller.mjs';

// The comparison of a session with a reference run of the same scenario and seed. Hand-built runs check
// the rules with numbers worked out below; two real runs of one scenario, worked by the eval's scripted
// controller with its documented delays (STCA answered after 5 s, or after 80 s), check them end to end.
const C = loadCountry(RO), countries = { RO: C };
const roundTrip = r => validateRecord(JSON.parse(JSON.stringify(r)), countries).record;
function played(faults, { seed = 4127, savedAt = '2026-12-20T10:00:00.000Z', objective = 'Sector routine.' } = {}) {
  const sim = new Sim(C); sim.load(buildLocalScenario(C, { sector: 'ARG', difficulty: 'intermediate', duration: 20, seed, objective }));
  const ctl = controller(faults); while (!sim.ended) { ctl(sim); sim.step(); }
  return roundTrip(buildRecord(sim, { country: 'RO', savedAt }));
}

describe('which sessions can be compared', () => {
  const a = played({ stca: 'late' }), b = played({}, { savedAt: '2026-12-21T10:00:00.000Z', objective: 'Sector routine.' });
  it('the same scenario as loaded and the same seed: the same key, whatever the controller did', () => {
    expect(scenarioKey(a)).toMatch(/^[0-9a-f]{16}$/);
    expect(sameScenario(a, b)).toBe(true);
    // the title and objective change no traffic; the injects as loaded count, not as edited in the session
    expect(scenarioKey({ ...a, scenario: { ...a.scenario, title: 'Other', objective: 'Other', injects: [] } })).toBe(scenarioKey(a));
    expect(scenarioKey({ ...a, replay: { ...a.replay, injects: a.replay.injects.slice(1) } })).not.toBe(scenarioKey(a));
    expect(scenarioKey({ ...a, scenario: { ...a.scenario, seed: 1 } })).not.toBe(scenarioKey(a));
    expect(sameScenario(a, played({}, { seed: 99 }))).toBe(false);
  });
  it('a record before version 7 has no key and matches nothing', () => {
    const { replay, views, ...v6 } = { ...a, schemaVersion: 6 };
    expect(scenarioKey(v6)).toBeNull();
    expect(sameScenario(v6, v6)).toBe(false);
  });
  it('the runs of a scenario for "all runs": same key only, the most recent, this one always in, oldest first', () => {
    const other = played({}, { seed: 99 });
    const many = Array.from({ length: 10 }, (_, k) => ({ ...b, id: `r${k}`, savedAt: `2026-12-${String(10 + k).padStart(2, '0')}T10:00:00.000Z` }));
    const runs = runsOfScenario(a, [...many, other, a]);
    expect(runs).toHaveLength(COMPARE.maxRuns);
    // many: 10 to 19 Dec; this session: 20 Dec. The 7 most recent others (13 to 19 Dec), then this one
    expect(runs.map(r => r.id)).toEqual(['r3', 'r4', 'r5', 'r6', 'r7', 'r8', 'r9', a.id]);
    expect(runs.some(r => r.id === other.id)).toBe(false);
    expect(runs.map(r => r.savedAt)).toEqual([...runs.map(r => r.savedAt)].sort());
    expect(runsOfScenario({ ...a, replay: null }, many)).toEqual([]);
  });
});

describe('clearances in words', () => {
  it('the kind of each clearance; nothing for what is not a manoeuvre', () => {
    expect(clearanceKind('climb FL380')).toEqual({ kind: 'level', dir: 'climb', value: 'FL380' });
    expect(clearanceKind('descend at 1500 ft/min or greater')).toEqual({ kind: 'level', dir: 'descend', value: '1500 ft/min' });
    expect(clearanceKind('approved: requests descend FL110')).toEqual({ kind: 'level', dir: 'descend', value: 'FL110', request: true });
    expect(clearanceKind('approved: requests 25° left for weather')).toEqual({ kind: 'heading', dir: 'left', value: '25°', request: true });
    expect(clearanceKind('turn heading 360')).toEqual({ kind: 'heading', heading: 0, value: '360' });
    expect(clearanceKind('resume own navigation')).toEqual({ kind: 'heading', dir: 'resume own navigation', value: '' });
    expect(clearanceKind('direct NERDI')).toEqual({ kind: 'direct', value: 'NERDI' });
    expect(clearanceKind('approved: requests direct LUGEB')).toEqual({ kind: 'direct', value: 'LUGEB' });
    expect(clearanceKind('speed 250 kt')).toEqual({ kind: 'speed', value: '250 kt' });
    expect(clearanceKind('maintain M.78')).toEqual({ kind: 'speed', value: 'M.78' });
    expect(clearanceKind('resume normal speed')).toEqual({ kind: 'speed', dir: 'resume normal speed', value: '' });
    for (const t of ['assume', 'transfer', 'emergency acknowledged', 'refused: requests climb FL380', 'military notified (COMLOSS)']) expect(clearanceKind(t), t).toBeNull();
  });
  it('a manoeuvre in words', () => {
    expect(actionWords({ kind: 'level', dir: 'descend', value: 'FL340' })).toBe('level descend FL340');
    expect(actionWords({ kind: 'heading', dir: 'right 30°', value: '120' })).toBe('heading right 30° (120)');
    expect(actionWords({ kind: 'heading', dir: 'left', value: '25°' })).toBe('heading left 25°');
    expect(actionWords({ kind: 'heading', dir: 'resume own navigation', value: '' })).toBe('heading resume own navigation');
    expect(actionWords({ kind: 'direct', dir: 'left 25°', value: 'NERDI' })).toBe('direct left 25° (NERDI)');
    expect(actionWords({ kind: 'speed', dir: 'slower', value: '250 kt' })).toBe('speed slower (250 kt)');
  });
});

describe('the rules, on hand-built runs', () => {
  // AAA flies east along y = 0 from x = 0 (1 NM/s, heading 090, 450 kt); BBB flies north along x = 60
  // from y = 60 (y is south). The route of each is its straight line. At 40 s the controller turns AAA
  // to heading 120: from then it goes 0.5 NM south per second as well. The STCA alert starts at 50 s
  // and ends at 70 s.
  const track = (cs, f, route) => ({ cs, from: 0, route, pts: new Map(Array.from({ length: 121 }, (_, t) => [t, f(t)])) });
  const aaa = track('AAA', t => (t <= 40 ? [t, 0, 350, 90, 450] : [t, 0.5 * (t - 40), 350, 120, 430]), [[0, 0], [200, 0]]);
  const bbb = track('BBB', t => [60, 60 - t, 350, 0, 450], [[60, 60], [60, -100]]);
  const run = (clearances, alerts) => ({ end: 120, tracks: new Map([['AAA', aaa], ['BBB', bbb]]), conflicts: [['BBB', 'AAA']], alerts, clearances });
  const item = { id: 'K1', kind: 'conflict', pair: ['AAA', 'BBB'], key: pairKey('AAA', 'BBB') };
  const alert = { id: 'S1', a: 'AAA', b: 'BBB', t: 50, losAt: null, end: 70, ours: true };

  it('distance off a line and the closest point of a pair', () => {
    expect(offLine([5, 3], [[0, 0], [10, 0]])).toBe(3);
    expect(offLine([-4, 3], [[0, 0], [10, 0]])).toBe(5); // beyond the end: to the end point
    expect(offLine([1, 1], [[0, 0]])).toBeCloseTo(Math.SQRT2);
    // the closest point: AAA at (t, 0.5(t-40)), BBB at (60, 60 - t); found by scanning each second
    const c = closestOf(run([], []), ['AAA', 'BBB']);
    const d = t => Math.hypot(t - 60, 0.5 * (t - 40) - (60 - t));
    const best = [...Array(121).keys()].reduce((b, t) => (d(t) < d(b) ? t : b), 0);
    expect(c).toEqual({ t: best, nm: Math.round(d(best) * 10) / 10, ft: 0 }); // both at FL350
    expect(closestOf({ tracks: new Map([['AAA', aaa]]) }, ['AAA', 'BBB'])).toBeNull();
    // the vertical distance at the laterally closest second: FL350 and FL370, 2000 ft
    const high = { ...bbb, pts: new Map([...bbb.pts].map(([t, p]) => [t, [p[0], p[1], 370, p[3], p[4]]])) };
    expect(closestOf({ tracks: new Map([['AAA', aaa], ['BBB', high]]) }, ['AAA', 'BBB']).ft).toBe(2000);
  });
  it('with an alert: the window, the manoeuvre and its direction, off route, the first action after it', () => {
    const res = resolutionOf(run([
      { id: 'C1', t: 40, cs: 'AAA', text: 'turn heading 120', result: 'ok' },
      { id: 'C2', t: 45, cs: 'BBB', text: 'climb FL370', result: 'say again' }, // not given: not counted
      { id: 'C3', t: 58, cs: 'BBB', text: 'climb FL370', result: 'ok' },
      { id: 'C4', t: 60, cs: 'CCC', text: 'climb FL390', result: 'ok' }, // another aircraft
      { id: 'C5', t: 90, cs: 'AAA', text: 'resume own navigation', result: 'ok' } // after the alert ended
    ], [alert]), item);
    expect(res.window).toEqual([0, 70]); // 5 min before 50 s is before the start
    expect(res.actions.map(a => [a.id, a.kind, a.dir])).toEqual([['C1', 'heading', 'right 30°'], ['C3', 'level', 'climb']]);
    expect(res.manoeuvred).toEqual(['AAA', 'BBB']);
    // AAA off its line y = 0 up to 70 + 300 s, clipped at 120 s: 0.5 * (120 - 40) = 40 NM; BBB stays on x = 60
    expect(res.offRoute).toEqual({ AAA: 40, BBB: 0 });
    expect([res.firstActionS, res.beforeAlert]).toEqual([8, 1]); // C3 at 58 s, C1 before the alert
    expect(resolutionText(res)).toEqual({ manoeuvred: 'AAA, BBB', clearances: 'AAA heading right 30° (120); BBB level climb FL370', offRoute: 'AAA 40.0 NM; BBB 0.0 NM', first: '8 s after it (1 before)' });
  });
  it('without an alert: from the start to 1 min after the closest point; no first action to give', () => {
    const r = run([{ id: 'C1', t: 40, cs: 'AAA', text: 'turn heading 120', result: 'ok' }], []);
    const res = resolutionOf(r, item), c = closestOf(r, item.pair);
    expect(res.window).toEqual([0, c.t + COMPARE.afterClosestS]);
    expect([res.alert, res.firstActionS]).toEqual([null, null]);
    expect(resolutionText(res).first).toBe('no STCA alert');
    expect(resolutionText(resolutionOf(run([], [alert]), item))).toMatchObject({ manoeuvred: 'none', clearances: 'none', first: 'none' });
    expect(resolutionText(resolutionOf(run([{ id: 'C1', t: 40, cs: 'AAA', text: 'turn heading 120', result: 'ok' }], [alert]), item)).first).toBe('none after it (1 before)');
  });
  it('the direction of a direct and of a speed clearance is read from what the aircraft did 60 s later', () => {
    const r = run([{ id: 'C2', t: 30, cs: 'AAA', text: 'speed 250 kt', result: 'ok' }, { id: 'C1', t: 40, cs: 'AAA', text: 'direct NERDI', result: 'ok' }, { id: 'C3', t: 41, cs: 'BBB', text: 'maintain M.78', result: 'ok' }], [alert]);
    const res = resolutionOf(r, item);
    expect(res.actions.map(a => [a.kind, a.dir])).toEqual([['speed', 'slower'], ['direct', 'right 30°'], ['speed', 'about the same speed']]);
  });
  it('shared items: built-in conflicts in every run, then STCA pairs in every run with the trainee\'s traffic in one', () => {
    const base = { tracks: new Map(), clearances: [], end: 100 };
    const r1 = { ...base, conflicts: [['AAA', 'BBB'], ['CCC', 'DDD']], alerts: [{ a: 'EEE', b: 'FFF', t: 30, ours: true }, { a: 'BBB', b: 'AAA', t: 10, ours: true }, { a: 'GGG', b: 'HHH', t: 20, ours: false }, { a: 'III', b: 'JJJ', t: 5, ours: false }] };
    const r2 = { ...base, conflicts: [['BBB', 'AAA']], alerts: [{ a: 'FFF', b: 'EEE', t: 90, ours: false }, { a: 'GGG', b: 'HHH', t: 25, ours: false }, { a: 'III', b: 'JJJ', t: 6, ours: true }] };
    expect(sharedItems([r1, r2]).map(i => [i.id, i.kind, i.pair.join('/')])).toEqual([['K1', 'conflict', 'AAA/BBB'], ['A1', 'stca', 'III/JJJ'], ['A2', 'stca', 'EEE/FFF']]);
    expect(sharedItems([])).toEqual([]);
  });
  it('trails: positions from a second to another, stopping where the aircraft left', () => {
    const r = run([], []);
    expect(trailsOf(r, ['AAA', 'ZZZ'], 10, 12)).toEqual([{ cs: 'AAA', pts: [[10, 0], [11, 0], [12, 0]] }, { cs: 'ZZZ', pts: [] }]);
  });
});

describe('two real runs of one scenario', () => {
  const trainee = played({ stca: 'late' }), reference = played({}, { savedAt: '2026-12-21T10:00:00.000Z' });
  const T = sampleRun(C, trainee, countries), R = sampleRun(C, reference, countries);
  it('the sampled run is the replay: the same positions at the same second', () => {
    const rp = new Replay(C, trainee, countries); rp.seek(400);
    for (const a of rp.sim.ac.filter(x => !x.oat)) expect(T.tracks.get(a.cs).pts.get(400).slice(0, 3)).toEqual([a.x, a.y, a.fl]);
    expect(T.end).toBe(trainee.elapsedS);
    expect(T.conflicts).toEqual(R.conflicts); // the built-in conflicts come from the scenario and seed
  });
  it('each built-in conflict compared: the same aircraft manoeuvred, the first action 80 s and 5 s after the alert', () => {
    const rows = compareRuns(T, R);
    expect(rows.length).toBeGreaterThanOrEqual(T.conflicts.length);
    for (const row of rows.filter(r => r.item.kind === 'conflict')) {
      expect(row.trainee.alert && row.reference.alert, row.item.id).toBeTruthy();
      expect([row.trainee.firstActionS, row.reference.firstActionS], row.item.id).toEqual([80, 5]); // the controller's delays
      expect(row.trainee.actions[0].kind).toBe('level');
      // the manoeuvred aircraft are exactly those the record's clearance log shows in the window
      const logged = rec => [...new Set(rec.clearances.filter(c => c.result === 'ok' && row.item.pair.includes(c.cs) && c.t >= row.trainee.window[0] && c.t <= row.trainee.window[1] && clearanceKind(c.text)).map(c => c.cs))];
      expect(row.trainee.manoeuvred).toEqual(logged(trainee));
    }
  });
});

describe('the reference run of each scenario', () => {
  const fake = () => { const m = new Map(); return { getItem: k => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), m }; };
  it('kept per scenario key in storage, never in a record', () => {
    const st = fake(), refs = referenceStore(st);
    expect(refs.get('k1')).toBeNull();
    refs.set('k1', 'rec-a'); refs.set('k2', 'rec-b'); refs.set('k1', 'rec-c');
    expect([refs.get('k1'), refs.get('k2')]).toEqual(['rec-c', 'rec-b']);
    expect(JSON.parse(st.m.get(REFERENCE_ITEM))).toEqual({ k1: 'rec-c', k2: 'rec-b' });
    refs.clear('k1');
    expect(refs.get('k1')).toBeNull();
    expect(referenceStore(st).get('k2')).toBe('rec-b'); // read again later
  });
  it('without storage, or with storage that fails: in memory for this page', () => {
    for (const st of [null, { getItem: () => { throw new Error('blocked'); }, setItem: () => { throw new Error('blocked'); } }]) {
      const refs = referenceStore(st);
      refs.set('k', 'r'); expect(refs.get('k')).toBe('r');
      refs.clear('k'); expect(refs.get('k')).toBeNull();
    }
  });
});
