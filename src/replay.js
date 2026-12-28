// Replay of a recorded session (records version 7): the scenario as loaded, the same seed, and every action
// the record kept (sim.actions, REPLAY_OPS) applied at the same simulated second, on a Sim of its own; the
// live Sim is never touched. DOM-free. A record is offered for replay only once checkReplay has played it
// to the end and found the same session: the same timeline, clearances, injects, alerts and statistics.
// A record saved before version 7, or one the current simulator or airspace data no longer reproduces,
// says why and is not replayed.
import { Sim } from './sim.js';
import { validateScenarioFile } from './scenario.js';
import { upgradeRecord, buildRecord } from './records.js';

/** leadS: "Replay from 30 s before"; speeds: the replay's speed choices. */
export const REPLAY = { leadS: 30, speeds: [1, 2, 4, 8, 16] };
/** What a replay must reproduce to be offered: these record fields, exactly. */
export const REPLAY_CHECK = ['elapsedS', 'completed', 'stats', 'injects', 'timeline', 'clearances', 'alerts'];
const NAMES = { elapsedS: 'the session length', completed: 'the end of the session', stats: 'the statistics', injects: 'the injects', timeline: 'the timeline', clearances: 'the clearances', alerts: 'the STCA alerts' };

/** Whether a record holds what a replay needs: { ok } or { ok: false, reason }. */
export function replayable(record) {
  const r = upgradeRecord(record);
  if (!r || !r.replay) return { ok: false, reason: 'This session was saved before every controller and instructor action was kept with it (records version 7), so it cannot be replayed exactly.' };
  return { ok: true };
}

/** The scenario as the session loaded it: the record's scenario with the injects and wind it started with. */
export function replayScenario(record, countries) {
  const r = upgradeRecord(record), v = validateScenarioFile(r.scenario, countries);
  if (!v.ok) return null;
  return { ...v.scenario, injects: r.replay.injects.map(i => ({ ...i })), wind: JSON.parse(JSON.stringify(r.replay.wind)) };
}

/** A replay on its own Sim: step() plays one simulated second, seek(t) goes to any second (back by playing again from 0). */
export class Replay {
  constructor(C, record, countries) {
    this.C = C; this.record = upgradeRecord(record);
    this.scenario = replayScenario(this.record, countries);
    if (!this.scenario) throw new Error('The scenario in this record does not load.');
    this.end = this.record.elapsedS;
    this.restart();
  }
  restart() {
    this.sim = new Sim(this.C);
    this.sim.load(structuredClone(this.scenario));
    this.k = 0;
    this.apply();
  }
  /** The record's actions at the current second, in their order. */
  apply() {
    const A = this.record.replay.actions, sim = this.sim;
    while (this.k < A.length && A[this.k].t <= sim.t) {
      const a = A[this.k++];
      if (a.t === sim.t) sim[a.op](...JSON.parse(JSON.stringify(a.args)));
    }
  }
  get t() { return this.sim.t; }
  get done() { return this.sim.t >= this.end || this.sim.ended; } // a record cannot hold more than the session
  step() {
    if (this.done) return false;
    this.sim.step(); this.apply();
    return true;
  }
  seek(t) {
    t = Math.max(0, Math.min(this.end, Math.round(t)));
    if (t < this.sim.t) this.restart();
    while (this.sim.t < t && this.step());
  }
}

/** The displayed positions of every aircraft, by second: Map callsign -> Map t -> [x, y]. */
const notePositions = (sim, tracks) => {
  for (const a of sim.ac) { if (!tracks.has(a.cs)) tracks.set(a.cs, new Map()); tracks.get(a.cs).set(sim.t, [a.px, a.py]); }
};

/**
 * Play a record to the end and compare it with the record. Returns { ok: true, tracks } (tracks: the
 * aircraft positions by second, for src/views.js) or { ok: false, reason }.
 */
export function checkReplay(C, record, countries) {
  const can = replayable(record);
  if (!can.ok) return can;
  let rp;
  try { rp = new Replay(C, record, countries); } catch (e) { return { ok: false, reason: `It cannot be replayed: ${e.message}` }; }
  const tracks = new Map();
  notePositions(rp.sim, tracks);
  try { while (rp.step()) notePositions(rp.sim, tracks); } catch (e) { return { ok: false, reason: `The replay stopped at ${rp.t} s: ${e.message}` }; }
  const r = rp.record, got = JSON.parse(JSON.stringify(buildRecord(rp.sim, { country: r.country, savedAt: r.savedAt, id: r.id })));
  const off = REPLAY_CHECK.find(k => JSON.stringify(got[k]) !== JSON.stringify(r[k]));
  if (off) return { ok: false, reason: `The replay does not match the record (${NAMES[off]} differ), so it is not shown: the simulator or its airspace data has changed since this session was saved.` };
  return { ok: true, tracks };
}
