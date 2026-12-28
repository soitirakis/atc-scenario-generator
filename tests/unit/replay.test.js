import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import RO from '../../data/RO/index.js';
import { loadCountry } from '../../src/country.js';
import { Sim, REPLAY_OPS } from '../../src/sim.js';
import { TRAINEE_COMMANDS } from '../../src/link.js';
import { buildLocalScenario } from '../../src/scenario.js';
import { buildRecord, validateRecord, upgradeRecord, SCHEMA_VERSION } from '../../src/records.js';
import { findingsOf } from '../../src/findings.js';
import { Replay, checkReplay, replayable, replayScenario, REPLAY_CHECK } from '../../src/replay.js';
import { controller } from '../../scripts/eval-controller.mjs';
import { GENERATED } from '../../scripts/eval-golden.mjs';

// Replay equivalence: a session played again from its record (scenario, seed, every action at its second)
// on a Sim of its own is the same session: positions every second, the log, the statistics, the record's
// lists and the findings. Checked for every golden record and for a scripted session in every RO sector
// configuration that uses every replayable action, the instructor's included.
const C = loadCountry(RO), countries = { RO: C };
const GOLDEN = new URL('../eval/golden/', import.meta.url);
const golden = fs.readdirSync(GOLDEN).filter(f => f.endsWith('.json') && !f.endsWith('.expected.json')).sort();
const roundTrip = r => validateRecord(JSON.parse(JSON.stringify(r)), countries).record; // as exported and imported

/** A fingerprint of the session at this second: every aircraft's position, level, control state and squawk. */
const frame = sim => sim.ac.map(a => [a.cs, a.x.toFixed(6), a.y.toFixed(6), a.fl.toFixed(4), a.ctl, a.sq, a.px.toFixed(6), a.py.toFixed(6)].join(',')).join(';');
const findingsPrint = r => createHash('sha256').update(JSON.stringify(findingsOf(r).map(f => [f.id, f.type, f.t, f.refs, f.aircraft, f.measured, f.limit, f.text]))).digest('hex');
const endState = sim => JSON.stringify([sim.logs, sim.debrief(), sim.stats, sim.clearances, sim.alerts.map(a => ({ ...a }))]);

/** Play the record's replay to the end: the frame of every second, and the Sim. */
function replayFrames(record) {
  const rp = new Replay(C, record, countries), frames = [frame(rp.sim)];
  while (rp.step()) frames.push(frame(rp.sim));
  return { frames, sim: rp.sim };
}

/**
 * The scripted instructor and trainee: the eval controller works the traffic, and the instructor uses every
 * instructor action, some of the trainee's that the controller does not, and the read-only tools (which
 * the replay never calls, so they must change nothing).
 */
function scripted(sim, ctl) {
  const mine = () => sim.ac.filter(a => a.ctl === 'ass' && a.lastIn && !a.oat), pick = k => { const m = mine(); return m.length ? m[k % m.length] : null; };
  const at = (t, fn) => { if (sim.t === t) { const r = fn(); return r; } };
  at(0, () => sim.setWind([{ fl: 300, dir: 280, kt: 70 }, { fl: 380, dir: 260, kt: 95 }]));
  at(20, () => sim.editInject(0, { min: 4, text: 'Edited by the instructor.' }));
  at(40, () => sim.delayInject(1, 1));
  at(50, () => sim.holdInject(2, true));
  at(130, () => { const a = pick(0); return a && sim.pilotRequest(a.id, 'climb', 390); });
  at(150, () => { const a = pick(1); return a && sim.pilotNextReply(a.id, 'refuse'); });
  at(170, () => { const a = pick(1); return a && sim.clearLevel(a.id, Math.round(a.cfl) - 20); }); // refused once
  at(200, () => { const a = pick(2); return a && sim.pilotDeviate(a.id, -25); });
  at(215, () => { const a = pick(2); return a && sim.resumeNav(a.id); });
  at(230, () => { const a = pick(3); return a && sim.pilotSquawk(a.id, '4321'); });
  at(260, () => { const a = pick(4); return a && sim.pilotSilent(a.id, 45); });
  at(300, () => sim.fireNow(sim.scenario.injects.length - 1));
  at(320, () => sim.setWind([]));
  at(360, () => { const a = pick(5); return a && sim.command(`${a.cs} H${String((Math.round(a.hdg / 10) * 10 + 30) % 360 || 360).padStart(3, '0')} S260`); });
  at(400, () => sim.holdInject(2, false));
  at(420, () => { const a = pick(6); return a && sim.turn(a.id, 90); });
  at(440, () => { const a = pick(6); return a && sim.resumeNav(a.id); });
  at(460, () => { const a = pick(7); return a && sim.mach(a.id, 0.78); });
  at(480, () => { const a = pick(7); return a && sim.resumeSpeed(a.id); });
  at(500, () => { const a = pick(8); return a && sim.clearLevel(a.id, Math.round(a.cfl) + 20); });
  at(505, () => { const a = pick(8); return a && sim.clearRate(a.id, 1500, 'max'); });
  at(540, () => { const a = pick(9); const w = a && a.route[a.route.length - 1]; return w && sim.direct(a.id, w.id); });
  at(600, () => sim.pilotNextReply(-1, null)); // no such aircraft: refused, and replayed refused
  if (ctl) ctl(sim);
  for (const a of sim.ac) if (a.emg && !a.emgAck && sim.t % 13 === 0) sim.ackEmergency(a.id);
  if (sim.t % 30 === 0) { sim.priorities(); sim.debrief(); for (const a of mine().slice(0, 2)) { sim.probeLevel(a.id, Math.round(a.cfl) + 20); sim.trajectory(a, 120, 10); } }
}

/** A scripted session in a sector, its record as exported and imported, and the original's frames. */
function session(sector, { minutes = 20, seed = 4127, difficulty = 'advanced' } = {}) {
  const scn = buildLocalScenario(C, { sector, difficulty, duration: minutes, seed, objective: 'Weather, military area, radio failure and emergency in a busy sector.' });
  const sim = new Sim(C); sim.load(scn);
  // a second's frame is taken after that second's actions, as the replay applies them
  const ctl = controller({ requests: 'late', stca: 'late', sayAgain: 97 }), frames = [];
  while (!sim.ended) { scripted(sim, ctl); frames.push(frame(sim)); sim.step(); }
  frames.push(frame(sim));
  return { sim, frames, record: roundTrip(buildRecord(sim, { country: 'RO', savedAt: '2026-12-22T10:00:00.000Z' })) };
}

describe('the action log (sim.actions)', () => {
  it('every trainee command is replayable, and the read-only probe is not logged', () => {
    for (const op of TRAINEE_COMMANDS.filter(c => c !== 'probeLevel')) expect(REPLAY_OPS).toContain(op);
    expect(REPLAY_OPS).not.toContain('probeLevel');
    for (const op of REPLAY_OPS) expect(typeof Sim.prototype[op]).toBe('function');
  });
  it('keeps the outermost call only, with its second; nothing from step(); reset on load', () => {
    const sim = new Sim(C); sim.load(buildLocalScenario(C, { sector: 'ARG', difficulty: 'foundational', duration: 20, seed: 3, objective: 'x' }));
    for (let k = 0; k < 40; k++) sim.step();
    const a = sim.ac.find(x => x.ctl === 'ass');
    sim.command(`${a.cs} 360 H090`); // command -> transmit -> clearLevel and turn inside
    sim.probeLevel(a.id, 380); sim.priorities();
    expect(sim.actions).toEqual([{ t: 40, op: 'command', args: [`${a.cs} 360 H090`] }]);
    for (let k = 0; k < 600; k++) sim.step(); // requests, injects and transfers the Sim makes itself
    expect(sim.actions).toHaveLength(1);
    sim.load(buildLocalScenario(C, { sector: 'ARG', difficulty: 'foundational', duration: 20, seed: 3, objective: 'x' }));
    expect(sim.actions).toEqual([]);
  });
  it('the record keeps the injects and wind as loaded, not as edited', () => {
    const { record, sim } = session('ARG', { minutes: 20 });
    expect(record.schemaVersion).toBe(SCHEMA_VERSION);
    expect(record.replay.injects[0].text).not.toBe('Edited by the instructor.');
    expect(record.scenario.injects[0].text).toBe('Edited by the instructor.');
    expect(record.replay.wind).not.toEqual(record.scenario.wind);
    const ops = new Set(record.replay.actions.map(a => a.op));
    for (const op of ['setWind', 'editInject', 'delayInject', 'holdInject', 'fireNow', 'pilotRequest', 'pilotNextReply', 'pilotDeviate', 'pilotSquawk', 'pilotSilent', 'command', 'turn', 'resumeNav', 'mach', 'resumeSpeed', 'clearLevel', 'clearRate', 'direct', 'assume', 'transfer']) expect(ops, op).toContain(op);
    expect(sim.actions).toEqual(record.replay.actions);
  });
});

describe('replay equivalence', () => {
  it('every RO sector configuration: positions every second, log, statistics, record and findings', () => {
    const sectors = Object.keys(C.sectors);
    expect(sectors.length).toBeGreaterThan(10); // elementary sectors, layers, collapsed configurations and the FIR
    for (const sector of sectors) {
      const s = session(sector), rp = replayFrames(s.record);
      expect(rp.frames.length, sector).toBe(s.frames.length);
      const k = rp.frames.findIndex((f, i) => f !== s.frames[i]);
      expect(k, `${sector}: first different second`).toBe(-1);
      expect(endState(rp.sim) === endState(s.sim), sector).toBe(true);
      const again = roundTrip(buildRecord(rp.sim, { country: 'RO', savedAt: s.record.savedAt }));
      for (const f of REPLAY_CHECK) expect(again[f], `${sector}: ${f}`).toEqual(s.record[f]);
      expect(findingsPrint(again), sector).toBe(findingsPrint(s.record));
      expect(checkReplay(C, s.record, countries).ok, sector).toBe(true);
    }
    }, 120000);
  it('a session stopped early replays to where it stopped', () => {
    const scn = buildLocalScenario(C, { sector: 'NER', difficulty: 'intermediate', duration: 30, seed: 11, objective: 'x' });
    const sim = new Sim(C); sim.load(scn); const ctl = controller();
    while (sim.t < 437) { ctl(sim); sim.step(); }
    const record = roundTrip(buildRecord(sim, { country: 'RO' })), rp = new Replay(C, record, countries);
    expect(record.completed).toBe(false);
    rp.seek(10000);
    expect([rp.t, rp.done, frame(rp.sim)]).toEqual([437, true, frame(sim)]);
    expect(checkReplay(C, record, countries).ok).toBe(true);
  });
  it('seeking back plays again from the start: the same second is the same picture', () => {
    const { record } = session('LOM', { minutes: 20 }), rp = new Replay(C, record, countries);
    rp.seek(700); const at700 = frame(rp.sim);
    rp.seek(950); rp.seek(700);
    expect(frame(rp.sim)).toBe(at700);
    rp.seek(-5); expect(rp.t).toBe(0);
  });
  it('the replay never touches another Sim', () => {
    const { record } = session('ARG', { minutes: 20 });
    const live = new Sim(C); live.load(buildLocalScenario(C, { sector: 'ARG', difficulty: 'foundational', duration: 20, seed: 1, objective: 'x' }));
    for (let k = 0; k < 30; k++) live.step();
    const before = endState(live) + frame(live);
    checkReplay(C, record, countries); new Replay(C, record, countries).seek(600);
    expect(endState(live) + frame(live)).toBe(before);
  });
});

describe('the golden records', () => {
  it('each generated one replays exactly, positions included; each real one says why it cannot be replayed', () => {
    let replayed = 0, refused = 0;
    for (const f of golden) {
      const record = JSON.parse(fs.readFileSync(new URL(f, GOLDEN), 'utf8')), name = f.replace('.json', ''), g = GENERATED.find(x => x.name === name);
      if (!g) {
        expect(record.schemaVersion, name).toBeLessThan(7);
        expect(checkReplay(C, record, countries), name).toEqual({ ok: false, reason: replayable(record).reason });
        expect(replayable(record).reason).toMatch(/saved before every controller and instructor action was kept/);
        refused++; continue;
      }
      // the original, played again as scripts/eval-golden.mjs plays it
      const scn = buildLocalScenario(C, { sector: g.sector, difficulty: g.difficulty, duration: g.duration, seed: g.seed, objective: 'Sector routine, requests and conflicts in a busy sector.' });
      const sim = new Sim(C); sim.load(scn); const ctl = g.faults ? controller(g.faults) : null, frames = [];
      while (!sim.ended) { if (ctl) ctl(sim); frames.push(frame(sim)); sim.step(); }
      frames.push(frame(sim));
      const rp = replayFrames(record);
      expect(rp.frames.length, name).toBe(frames.length);
      expect(rp.frames.findIndex((f, i) => f !== frames[i]), `${name}: first different second`).toBe(-1);
      expect(endState(rp.sim) === endState(sim), name).toBe(true);
      expect(findingsPrint(roundTrip(buildRecord(rp.sim, { country: 'RO', savedAt: record.savedAt }))), name).toBe(findingsPrint(record));
      expect(checkReplay(C, record, countries).ok, name).toBe(true);
      replayed++;
    }
    expect([replayed, refused]).toEqual([GENERATED.length, golden.length - GENERATED.length]);
  }, 60000);
});

describe('records that cannot be replayed exactly say so', () => {
  const { record } = session('NER', { minutes: 20 });
  it('a record saved before version 7', () => {
    const { replay, views, ...v6 } = { ...record, schemaVersion: 6 };
    expect(upgradeRecord(v6)).toMatchObject({ replay: null, views: [] });
    expect(replayable(v6)).toEqual({ ok: false, reason: 'This session was saved before every controller and instructor action was kept with it (records version 7), so it cannot be replayed exactly.' });
  });
  it('a record the replay does not reproduce (an action missing, or another simulator): which part differs', () => {
    const cut = structuredClone(record), k = cut.replay.actions.findIndex(a => a.op === 'assume');
    cut.replay.actions.splice(k, 1);
    expect(checkReplay(C, cut, countries)).toEqual({ ok: false, reason: expect.stringMatching(/^The replay does not match the record \((the statistics|the timeline|the clearances|the STCA alerts|the injects) differ\), so it is not shown: the simulator or its airspace data has changed since this session was saved\.$/) });
    const shorter = { ...structuredClone(record), elapsedS: record.elapsedS + 5 };
    expect(checkReplay(C, shorter, countries).reason).toMatch(/\(the session length differ\)/);
  });
  it('a record whose scenario does not load, or whose actions are not valid', () => {
    const bad = { ...structuredClone(record), scenario: { ...record.scenario, sector: 'NOPE' } };
    expect(replayScenario(bad, countries)).toBeNull();
    expect(checkReplay(C, bad, countries)).toEqual({ ok: false, reason: 'It cannot be replayed: The scenario in this record does not load.' });
    const ops = structuredClone(record); ops.replay.actions[0] = { t: 0, op: 'load', args: [] };
    expect(validateRecord(ops, countries).errors).toEqual(['replay.actions 1 must be { t, op: one of the replayable actions, args: a list }.']);
    const order = structuredClone(record); order.replay.actions.push({ t: 0, op: 'assume', args: [1] });
    expect(validateRecord(order, countries).errors).toEqual([`replay.actions ${order.replay.actions.length}: actions must be in time order.`]);
    for (const rp of [[], { injects: [{ min: 3, type: 'NOPE', text: '' }], wind: [], actions: [] }, { injects: [], wind: {}, actions: {} }])
      expect(validateRecord({ ...structuredClone(record), replay: rp }, countries).ok).toBe(false);
  });
});
