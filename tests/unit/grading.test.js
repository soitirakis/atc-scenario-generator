import { describe, it, expect } from 'vitest';
import RO from '../../data/RO/index.js';
import { loadCountry } from '../../src/country.js';
import { Sim, GRADING, RADIO, CIVMIL, TARGETING, TYPES, RESPONSES } from '../../src/sim.js';
import { buildRecord } from '../../src/records.js';
import { findingsOf } from '../../src/findings.js';
import { buildLocalScenario } from '../../src/scenario.js';
import { pip } from '../../src/geo.js';

const C = loadCountry(RO);
const cfg = { sector: 'ARG', difficulty: 'intermediate', duration: 30, seed: 4127, objective: 'General radar handling.' };
const run = (sim, s) => { for (let i = 0; i < s; i++) sim.step(); };

/** Fire one inject of `type` at minute 1 and return the sim, the inject and the aircraft it acted on. */
const fired = type => {
  const scn = buildLocalScenario(C, cfg);
  scn.injects = [{ min: 1, type, text: '' }];
  const sim = new Sim(C);
  sim.load(scn);
  run(sim, 61);
  const inj = sim.scenario.injects[0];
  expect(inj.status).toBe('fired');
  expect(inj.result, `${type} should be graded`).toMatchObject({ state: 'pending' });
  return { sim, inj, a: inj.g.ac };
};
/** Leave only the given aircraft and stop new traffic, so the case is not decided by other flights. */
const only = (sim, ...keep) => { sim.ac = keep; sim.target = 0; };
/** A second aircraft placed `nm` east of `a`, `ft` above it. */
const intruder = (sim, a, nm, ft = 0) => {
  const b = sim.initKinematics(sim.makeAircraft({ cs: 'INT1', type: 'A320', x: a.x + nm, y: a.y, fl: a.fl + ft / 100, cfl: a.fl + ft / 100, sfl: a.fl + ft / 100, route: [{ id: 'FAR', xy: [a.x + nm, a.y - 2000] }], entry: 'X', exit: 'Y' }));
  sim.ac.push(b);
  return b;
};
/** The point deepest inside an area polygon (farthest from its edges), on a 1 NM grid. */
const insideOf = z => {
  const xs = z.poly.map(p => p[0]), ys = z.poly.map(p => p[1]);
  const edge = ([x, y]) => Math.min(...z.poly.map((p, i) => {
    const q = z.poly[(i + 1) % z.poly.length], dx = q[0] - p[0], dy = q[1] - p[1], L2 = dx * dx + dy * dy;
    const t = L2 ? Math.max(0, Math.min(1, ((x - p[0]) * dx + (y - p[1]) * dy) / L2)) : 0;
    return Math.hypot(x - p[0] - t * dx, y - p[1] - t * dy);
  }));
  let best = null, depth = 0;
  for (let y = Math.min(...ys); y < Math.max(...ys); y++) for (let x = Math.min(...xs); x < Math.max(...xs); x++) {
    if (pip([x, y], z.poly) && edge([x, y]) > depth) { depth = edge([x, y]); best = { x, y }; }
  }
  if (depth < 5) throw new Error(`${z.id}: no point 5 NM inside`);
  return best;
};
/** Step until the inject has a final result (or `max` seconds pass). */
const settle = (sim, inj, max = 1200) => { for (let i = 0; i < max && inj.result.state === 'pending'; i++) sim.step(); return inj.result; };

describe('inject grading', () => {
  it('every inject type has an objective and limits in GRADING', () => {
    for (const t of ['LEVEL_BUST', 'RADIO_FAILURE', 'EMERGENCY_DESCENT', 'WEATHER_CELL', 'MILITARY_TSA', 'POPUP_TRAFFIC', 'CLIMB_REQUEST', 'COORD_REQUEST', 'LATE_TRANSFER', 'READBACK_ERROR', 'SIMILAR_CALLSIGN', 'COMLOSS', 'OAT_FORMATION', 'TSA_EXTENSION']) {
      expect(GRADING[t], t).toBeTruthy();
      expect(GRADING[t].text, t).toMatch(/\w/);
    }
  });

  it('LEVEL_BUST met: level re-cleared within 60 s', () => {
    const { sim, inj, a } = fired('LEVEL_BUST');
    run(sim, 20);
    sim.clearLevel(a.id, a.cfl);
    const r = settle(sim, inj);
    expect(r.state).toBe('met');
    expect(r.t).toBeLessThanOrEqual(GRADING.LEVEL_BUST.reclearS);
  });
  it('LEVEL_BUST not met: no re-clearance within 60 s', () => {
    const { sim, inj } = fired('LEVEL_BUST');
    const r = settle(sim, inj);
    expect(r.state).toBe('not met');
    expect(r.reason).toMatch(/not re-cleared within 60 s/);
  });

  it('RADIO_FAILURE met: nobody within 5 NM / 1000 ft while it is silent', () => {
    const { sim, inj, a } = fired('RADIO_FAILURE');
    only(sim, a);
    const r = settle(sim, inj);
    expect(a.rcf).toBe(0);
    expect(r.state).toBe('met');
    expect(r.reason).toMatch(/no traffic within 5 NM/);
  });
  it('RADIO_FAILURE not met: another aircraft inside 5 NM / 1000 ft of the 7600 track', () => {
    const { sim, inj, a } = fired('RADIO_FAILURE');
    only(sim, a);
    intruder(sim, a, 3, 500);
    const r = settle(sim, inj, 5);
    expect(r.state).toBe('not met');
    expect(r.reason).toMatch(/INT1 within \d\.\d NM \/ 500 ft/);
  });

  it('EMERGENCY_DESCENT met: acknowledged within 30 s, no STCA in the descent', () => {
    const { sim, inj, a } = fired('EMERGENCY_DESCENT');
    only(sim, a);
    run(sim, 10);
    sim.ackEmergency(a.id);
    const r = settle(sim, inj);
    expect(r.state).toBe('met');
    expect(r.t).toBe(11);
    // ends when it reaches FL100, or earlier if it diverts out of the sector
    expect(a.fl <= GRADING.EMERGENCY_DESCENT.untilFL + 0.5 || !sim.get(a.id)).toBe(true);
    expect(r.reason).toMatch(/no STCA (in the descent|until it left at FL\d+)/);
  });
  it('EMERGENCY_DESCENT not met: acknowledged too late', () => {
    const { sim, inj, a } = fired('EMERGENCY_DESCENT');
    only(sim, a);
    run(sim, 40);
    const r = inj.result;
    expect(r.state).toBe('not met');
    expect(r.reason).toMatch(/not acknowledged within 30 s/);
    sim.ackEmergency(a.id); // a later acknowledgement does not change the result
    run(sim, 2);
    expect(inj.result.state).toBe('not met');
  });
  it('EMERGENCY_DESCENT not met: STCA with it during the descent', () => {
    const { sim, inj, a } = fired('EMERGENCY_DESCENT');
    only(sim, a);
    sim.ackEmergency(a.id);
    intruder(sim, a, 2, -1500);
    const r = settle(sim, inj, 30);
    expect(r.state).toBe('not met');
    expect(r.reason).toMatch(/STCA with INT1/);
  });

  it('WEATHER_CELL met: every deviation request answered before a self-deviation', () => {
    const { sim, inj } = fired('WEATHER_CELL');
    let asked = 0;
    for (let i = 0; i < GRADING.WEATHER_CELL.windowS + 5 && inj.result.state === 'pending'; i++) {
      for (const x of sim.ac) if (x.req && x.req.kind === 'wx') { sim.answer(x.id, true); asked++; }
      sim.step();
    }
    expect(asked).toBeGreaterThan(0);
    expect(inj.result.state).toBe('met');
    expect(inj.result.reason).toMatch(/answered, slowest 0 s/);
  });
  it('WEATHER_CELL not met: an aircraft deviates with its request unanswered', () => {
    const { sim, inj } = fired('WEATHER_CELL');
    const r = settle(sim, inj, GRADING.WEATHER_CELL.windowS);
    expect(r.state).toBe('not met');
    expect(r.reason).toMatch(/deviat|not answered/);
  });

  it('MILITARY_TSA activates a real ENR 5.2 area reaching cruise levels over the sector', () => {
    const { sim, inj } = fired('MILITARY_TSA');
    const z = inj.g.zone;
    expect(sim.C.areas.map(a => a.id)).toContain(z.id);
    expect(inj.target).toBe(z.id);
    expect(z.upper).toBeGreaterThan(245);
    expect(z.lower).toBeLessThan(410);
    expect(z.at - sim.t).toBe(300 - 1); // active five minutes after the inject fired
  });
  it('MILITARY_TSA met: none of your aircraft inside for 10 min after activation', () => {
    const { sim, inj } = fired('MILITARY_TSA');
    only(sim);
    const r = settle(sim, inj);
    expect(r.state).toBe('met');
    expect(r.t).toBe(GRADING.MILITARY_TSA.windowS);
  });
  it('MILITARY_TSA not met: one of your aircraft inside the active area within its limits', () => {
    const { sim, inj } = fired('MILITARY_TSA');
    only(sim);
    const z = inj.g.zone, fl = Math.min(z.upper, 410) - 10;
    run(sim, z.at - sim.t);
    intruder(sim, { ...insideOf(z), fl }, 0).ctl = 'ass';
    const r = settle(sim, inj, 3);
    expect(r.state).toBe('not met');
    expect(r.reason).toMatch(new RegExp(`INT1 inside ${z.id} at FL${fl}`));
  });
  it('MILITARY_TSA: an aircraft outside the vertical limits does not count', () => {
    const { sim, inj } = fired('MILITARY_TSA');
    only(sim);
    const z = inj.g.zone;
    run(sim, z.at - sim.t);
    intruder(sim, { ...insideOf(z), fl: z.lower - 20 }, 0).ctl = 'ass';
    run(sim, 5);
    expect(inj.result.state).toBe('pending');
  });
  it('MILITARY_TSA: an aircraft that is not yours (not assumed or pending) does not count', () => {
    const { sim, inj } = fired('MILITARY_TSA');
    only(sim);
    const z = inj.g.zone;
    run(sim, z.at - sim.t);
    intruder(sim, { ...insideOf(z), fl: Math.min(z.upper, 410) - 10 }, 0).ctl = 'none';
    run(sim, 5);
    expect(inj.result.state).toBe('pending');
  });

  it('POPUP_TRAFFIC met: no STCA with it in its first 3 min', () => {
    const { sim, inj, a } = fired('POPUP_TRAFFIC');
    only(sim, a);
    const r = settle(sim, inj);
    expect(r.state).toBe('met');
    expect(r.t).toBe(GRADING.POPUP_TRAFFIC.windowS);
  });
  it('POPUP_TRAFFIC not met: STCA involving it', () => {
    const { sim, inj, a } = fired('POPUP_TRAFFIC');
    only(sim, a);
    intruder(sim, a, 2);
    const r = settle(sim, inj, 30);
    expect(r.state).toBe('not met');
    expect(r.reason).toMatch(/STCA with INT1/);
  });

  it('CLIMB_REQUEST met: answered within 60 s', () => {
    const { sim, inj, a } = fired('CLIMB_REQUEST');
    run(sim, 15);
    sim.answer(a.id, true);
    const r = settle(sim, inj);
    expect(r.state).toBe('met');
    expect(r.t).toBe(16);
  });
  it('CLIMB_REQUEST not met: no answer within 60 s, with the level asked for', () => {
    const { sim, inj } = fired('CLIMB_REQUEST');
    const r = settle(sim, inj);
    expect(r.state).toBe('not met');
    expect(r.reason).toBe(`no clearance or reply within 60 s (requested FL${String(inj.g.req.value).padStart(3, '0')})`);
  });

  it('COORD_REQUEST met: answered in time and the aircraft leaves at the agreed level', () => {
    const { sim, inj, a } = fired('COORD_REQUEST');
    run(sim, 5);
    sim.answer(a.id, true);
    sim.step();
    expect(inj.result.state).toBe('pending'); // still waiting for it to leave
    sim.clearLevel(a.id, a.xfl);
    sim.transfer(a.id);
    const r = settle(sim, inj, 2);
    expect(r.state).toBe('met');
    expect(r.reason).toMatch(/left at the agreed FL/);
  });
  it('COORD_REQUEST not met: the aircraft leaves at another level', () => {
    const { sim, inj, a } = fired('COORD_REQUEST');
    sim.answer(a.id, true);
    sim.clearLevel(a.id, a.xfl + 20);
    sim.transfer(a.id);
    const r = settle(sim, inj, 2);
    expect(r.state).toBe('not met');
    expect(r.reason).toMatch(/left at FL\d+, agreed FL\d+/);
  });
  it('COORD_REQUEST not met: no reply to the next sector within 60 s; a level clearance to the aircraft is not that reply', () => {
    const { sim, inj, a } = fired('COORD_REQUEST');
    run(sim, 5);
    expect(sim.clearLevel(a.id, inj.g.req.value)).toMatchObject({ ok: true }); // to the aircraft, not to the next sector
    const r = settle(sim, inj);
    expect(r.state).toBe('not met');
    expect(r.reason).toBe('no reply to the next sector within 60 s');
  });

  it('LATE_TRANSFER met: assumed within 30 s of its first call', () => {
    const { sim, inj, a } = fired('LATE_TRANSFER');
    for (let i = 0; i < 300 && !a.lastIn; i++) sim.step();
    run(sim, 10);
    sim.assume(a.id);
    const r = settle(sim, inj, 2);
    expect(r.state).toBe('met');
    expect(r.t).toBeLessThanOrEqual(GRADING.LATE_TRANSFER.assumeS);
  });
  it('LATE_TRANSFER not met: not assumed within 30 s', () => {
    const { sim, inj, a } = fired('LATE_TRANSFER');
    for (let i = 0; i < 300 && !a.lastIn; i++) sim.step();
    const r = settle(sim, inj, 40);
    expect(r.state).toBe('not met');
    expect(r.reason).toMatch(/not assumed within 30 s/);
  });

  /* readback error: the next level or heading clearance is read back wrong */
  const free = sim => { for (let i = 0; i < 30 && sim.freqBusy(); i++) sim.step(); };
  const wrongReadback = () => {
    const { sim, inj } = fired('READBACK_ERROR');
    const a = sim.ac.find(x => x.ctl === 'ass' && !x.rcf && !x.emg), from = Math.round(a.cfl), fl = from + 20;
    free(sim);
    sim.clearLevel(a.id, fl);
    expect(a.cfl).toBe(from); // the aircraft does nothing yet: it will act on its readback
    for (let i = 0; i < 20 && inj.g.rbAt === undefined; i++) sim.step();
    const rb = sim.logs.find(l => l.cls === 'p');
    expect(rb.text).toMatch(new RegExp(`^climb FL(${fl - 10}|${fl + 10}), ${a.cs}$`)); // read back 1000 ft off
    return { sim, inj, a, fl, wrong: +rb.text.match(/FL(\d+)/)[1] };
  };
  it('READBACK_ERROR met: the wrong readback is corrected before the aircraft acts on it', () => {
    const { sim, inj, a, fl } = wrongReadback();
    free(sim);
    sim.clearLevel(a.id, fl); // "negative, climb FL..." : the correction
    const r = settle(sim, inj, 5);
    expect(r.state).toBe('met');
    expect(r.reason).toMatch(/corrected \d+ s after the readback/);
    run(sim, RADIO.actS + 5);
    expect([a.cfl, a.sfl]).toEqual([fl, fl]); // it never set the wrong level
  });
  it('READBACK_ERROR not met: nobody corrects it and the aircraft sets the wrong level', () => {
    const { sim, inj, a, fl, wrong } = wrongReadback();
    const r = settle(sim, inj, RADIO.actS + 2);
    expect(r.state).toBe('not met');
    expect(r.t).toBe(RADIO.actS);
    expect(r.reason).toMatch(new RegExp(`${a.cs} acted on the wrong readback`));
    expect([a.cfl, a.sfl]).toEqual([fl, wrong]); // cleared level as given, selected level as read back
    sim.step();
    expect(sim.nets.clam.get(a.id).kind).toBe('SFL'); // CLAM sees the mismatch
  });
  it('READBACK_ERROR: not graded when no level or heading clearance comes in its window', () => {
    const { sim, inj } = fired('READBACK_ERROR');
    run(sim, GRADING.READBACK_ERROR.windowS + 2);
    expect(inj.result).toBeNull();
    expect(sim.timeline.some(e => /Readback error: not graded/.test(e.text))).toBe(true);
  });

  /* similar callsigns: one takes the other's clearance */
  const takenClearance = () => {
    const { sim, inj } = fired('SIMILAR_CALLSIGN');
    const [a, b] = inj.g.pair;
    expect(b.cs).not.toBe(a.cs);
    expect(b.cs.slice(0, 3)).toBe(a.cs.slice(0, 3));
    expect(b.ctl).toBe('pend'); // calling on frequency
    sim.assume(b.id);
    free(sim);
    const fl = Math.round(a.cfl) + 20, bFrom = Math.round(b.cfl);
    sim.clearLevel(a.id, fl);
    for (let i = 0; i < 20 && inj.g.rbAt === undefined; i++) sim.step();
    expect(sim.logs.find(l => l.cls === 'p').text).toBe(`climb FL${fl}, ${b.cs}`); // the wrong one reads back
    return { sim, inj, a, b, fl, bFrom };
  };
  it('SIMILAR_CALLSIGN met: the wrong aircraft is stopped before it acts on the clearance', () => {
    const { sim, inj, b, bFrom } = takenClearance();
    free(sim);
    sim.clearLevel(b.id, bFrom); // "negative, maintain FL..."
    const r = settle(sim, inj, 5);
    expect(r.state).toBe('met');
    run(sim, RADIO.actS + 5);
    expect(b.cfl).toBe(bFrom);
  });
  it('SIMILAR_CALLSIGN not met: the wrong aircraft takes the clearance and nobody stops it', () => {
    const { sim, inj, a, b, fl } = takenClearance();
    const aFrom = a.cfl;
    const r = settle(sim, inj, RADIO.actS + 2);
    expect(r.state).toBe('not met');
    expect(r.reason).toMatch(new RegExp(`${b.cs} acted on ${b.cs} taking ${a.cs}'s clearance`));
    expect(b.cfl).toBe(fl); // the other flight climbs
    expect(a.cfl).toBe(aFrom); // the one it was meant for does not
  });

  /* civil-military */
  const comlossToQra = (notify = true) => {
    const { sim, inj, a } = fired('COMLOSS');
    only(sim, a);
    run(sim, inj.g.declareAt - sim.t);
    if (notify) { sim.notifyMil(a.id); run(sim, CIVMIL.scrambleS + 1); }
    return { sim, inj, a, q: inj.g.qra };
  };
  it('COMLOSS met: military notified in time, QRA coordination answered, traffic kept clear', () => {
    const { sim, inj, q } = comlossToQra();
    sim.answer(q.id, true);
    const r = settle(sim, inj, 3000);
    expect(r.state).toBe('met');
    expect(r.reason).toMatch(new RegExp(`military notified 0 s after COMLOSS, coordination answered after \\d+ s, separation from ${q.cs} kept`));
  });
  it('COMLOSS not met: the military is not notified within 2 min', () => {
    const { sim, inj } = comlossToQra(false);
    const r = settle(sim, inj, CIVMIL.notifyS + 2);
    expect(r.state).toBe('not met');
    expect(r.reason).toBe('military not notified within 2 min of COMLOSS');
  });
  it('COMLOSS not met: one of your aircraft inside 5 NM / 2000 ft of the QRA', () => {
    const { sim, inj, q } = comlossToQra();
    sim.answer(q.id, true);
    intruder(sim, q, 3, 1500).ctl = 'ass';
    const r = settle(sim, inj, 3);
    expect(r.state).toBe('not met');
    expect(r.reason).toMatch(new RegExp(`INT1 within \\d\\.\\d NM / \\d+ ft of ${q.cs} \\(OAT\\)`)); // the fighters are climbing
  });
  it('OAT_FORMATION met: acknowledged in time and traffic kept clear', () => {
    const { sim, inj, a } = fired('OAT_FORMATION');
    only(sim, a);
    sim.answer(a.id, true);
    const r = settle(sim, inj, 3000);
    expect(r.state).toBe('met');
    expect(r.reason).toMatch(/coordination answered after \d+ s, separation from .* kept/);
  });
  it('OAT_FORMATION not met: the military coordination is not answered within 60 s', () => {
    const { sim, inj } = fired('OAT_FORMATION');
    const r = settle(sim, inj, CIVMIL.coordS + 2);
    expect(r.state).toBe('not met');
    expect(r.reason).toBe('coordination: no reply within 60 s');
  });
  it('OAT_FORMATION not met: one of your aircraft inside 5 NM / 2000 ft of the non-RVSM formation', () => {
    const { sim, inj, a } = fired('OAT_FORMATION');
    only(sim, a);
    sim.answer(a.id, true);
    intruder(sim, a, 3, a.fl >= 290 ? 1500 : 500).ctl = 'ass';
    const r = settle(sim, inj, 3);
    expect(r.state).toBe('not met');
    expect(r.reason).toMatch(new RegExp(`INT1 within .* of ${a.cs} \\(OAT, non-RVSM\\)`));
  });
  it('TSA_EXTENSION met: none of your aircraft inside the area at short notice', () => {
    const { sim, inj } = fired('TSA_EXTENSION');
    only(sim);
    expect(settle(sim, inj).state).toBe('met');
  });
  it('TSA_EXTENSION not met: one of your aircraft inside it within its limits', () => {
    const { sim, inj } = fired('TSA_EXTENSION');
    only(sim);
    const z = inj.g.zone;
    run(sim, z.at - sim.t);
    intruder(sim, { ...insideOf(z), fl: Math.min(z.upper, 410) - 10 }, 0).ctl = 'ass';
    const r = settle(sim, inj, 3);
    expect(r.state).toBe('not met');
    expect(r.reason).toMatch(new RegExp(`INT1 inside ${z.id}`));
  });

  it('the debrief lists each inject with its result, and a timeline of key events', () => {
    const { sim, a } = fired('LEVEL_BUST');
    sim.clearLevel(a.id, a.cfl);
    sim.step();
    const d = sim.debrief();
    expect(d.injects).toHaveLength(1);
    expect(d.injects[0]).toMatchObject({ type: 'LEVEL_BUST', target: a.cs, result: { state: 'met' } });
    expect(d.timeline.map(e => e.text)).toEqual(expect.arrayContaining([expect.stringMatching(/fired$/), expect.stringMatching(/: met \(re-cleared after/)]));
  });

  it('grading does not change the seeded session', () => {
    const go = () => { const s = new Sim(C), scn = buildLocalScenario(C, cfg); s.load(scn); run(s, 900); return s.debrief(); };
    expect(go()).toEqual(go());
  });
});

describe('inject targeting: only an aircraft the trainee can answer', () => {
  // the first real debrief: a level bust on ROT344, transferred 14 s before; a request from THY2536, transferred
  const routine = sim => { for (const a of sim.ac) { if (a.ctl === 'pend' || a.noXfer) sim.assume(a.id); if (a.ctl === 'ass' && a.tExit !== null && a.tExit <= 45) sim.transfer(a.id); } };
  const types = Object.keys(TARGETING.minStayS);

  it('every inject that needs a response picks an aircraft on the frequency that stays long enough, over every sector', () => {
    let checked = 0;
    for (const sector of Object.keys(C.sectors)) {
      const scn = buildLocalScenario(C, { ...cfg, sector, difficulty: 'advanced' });
      scn.injects = types.map((type, k) => ({ min: 2 + k * 4, type, text: '' }));
      const sim = new Sim(C); sim.load(scn);
      const fire = sim.fireInject.bind(sim);
      sim.fireInject = (inj, o) => {
        fire(inj, o);
        const a = inj.g && inj.g.ac;
        if (!a || inj.status !== 'fired') return;
        checked++;
        expect(['pend', 'ass'], `${sector} ${inj.type} ${a.cs}`).toContain(a.ctl);
        expect(a.tExit === null || a.tExit >= TARGETING.minStayS[inj.type], `${sector} ${inj.type} ${a.cs} leaves in ${a.tExit} s`).toBe(true);
      };
      while (!sim.ended) { routine(sim); sim.step(); }
    }
    expect(checked).toBeGreaterThan(Object.keys(C.sectors).length * 2);
  }, 120_000);
  it('none qualifies: the inject waits a minute at a time, tells the instructor, then fires with nothing to act on', () => {
    const scn = buildLocalScenario(C, cfg);
    scn.injects = [{ min: 2, type: 'LEVEL_BUST', text: '' }];
    const sim = new Sim(C); sim.load(scn);
    run(sim, 100);
    for (const a of sim.ac) a.ctl = 'xfer'; // all transferred: nothing the trainee can clear
    sim.computeInbound = () => {};
    run(sim, 30);
    const inj = sim.scenario.injects[0];
    expect(inj).toMatchObject({ status: 'pending', dueAt: 180 });
    expect(sim.logs.find(l => l.who === 'i' && /^Inject Level bust waits 01:00: no aircraft on your frequency stays 02:00/.test(l.text))).toBeTruthy();
    expect(sim.priorities().find(p => p.instr).h).toBe('Inject in 00:50');
    run(sim, TARGETING.maxDelayS);
    expect(inj).toMatchObject({ status: 'fired', firedAt: 120 + TARGETING.maxDelayS, target: null, result: null });
    expect(sim.logs.some(l => l.who === 'i' && /^Inject Level bust skipped after 05:00/.test(l.text))).toBe(true);
  });
  it('the instructor\'s Fire now does not wait: with no aircraft staying long enough it takes one on the frequency', () => {
    const scn = buildLocalScenario(C, cfg);
    scn.injects = [{ min: 20, type: 'COMLOSS', text: '' }];
    const sim = new Sim(C); sim.load(scn);
    run(sim, 10);
    expect(sim.injectPool('COMLOSS')).toEqual([]); // nothing stays 15 min
    expect(sim.fireNow(0)).toBe(true);
    const inj = sim.scenario.injects[0];
    expect(inj.status).toBe('fired');
    expect(['pend', 'ass']).toContain(inj.g.ac.ctl);
    expect(inj.g.onFreqAtFire).toBe(true);
  });
  it('not graded: an aircraft that was not on the frequency (fired by the instructor anyway)', () => {
    const { sim, inj, a } = fired('LEVEL_BUST');
    inj.g.onFreqAtFire = false;
    run(sim, 2);
    expect(inj.result).toBeNull();
    expect(sim.timeline.at(-1).text).toBe(`Level bust: not graded (${a.cs} was not on your frequency)`);
  });
  it('not graded: the aircraft left before it could be answered, inside the limit', () => {
    for (const type of ['LEVEL_BUST', 'CLIMB_REQUEST', 'EMERGENCY_DESCENT']) {
      const { sim, inj, a } = fired(type);
      sim.ac = sim.ac.filter(x => x !== a);
      run(sim, 2);
      expect(inj.result, type).toBeNull();
      expect(sim.timeline.some(e => e.text === `${TYPES[type]}: not graded (${a.cs} left before it could be answered)`), type).toBe(true);
    }
  });
  it('still not met when the limit passes with no answer while the aircraft is there', () => {
    const { sim, inj } = fired('CLIMB_REQUEST');
    run(sim, GRADING.CLIMB_REQUEST.answerS + 2);
    expect(inj.result).toMatchObject({ state: 'not met' });
  });
});

describe('a request is answered by a reply or by a clearance on its subject', () => {
  // busy2.json: "DLH753 requests climb FL380 (ride report)" at 17:00, "DLH753 climb FL380" at 17:14
  // (readback at 17:16) was graded "not answered within 60 s"
  const FL = n => `FL${String(n).padStart(3, '0')}`;
  const free = sim => { for (let i = 0; i < 30 && sim.freqBusy(); i++) sim.step(); };
  const levelRequest = () => { const x = fired('CLIMB_REQUEST'); return { ...x, req: x.inj.g.req }; };
  /** Step until `s` seconds after the request. */
  const at = (sim, req, s) => { while (sim.t < req.t + s) sim.step(); };

  it('the busy2.json case: the requested level cleared 14 s after the request: met in 14 s, by that clearance', () => {
    const { sim, inj, a, req } = levelRequest();
    at(sim, req, 14);
    expect(sim.clearLevel(a.id, req.value)).toMatchObject({ ok: true });
    expect(req).toMatchObject({ answeredAt: req.t + 14, answeredBy: `climb ${FL(req.value)}` });
    expect(a.req).toBeNull();
    const r = settle(sim, inj, 4); // the readback comes later; the response is the transmission
    expect(r).toMatchObject({ state: 'met', t: 14, reason: `answered after 14 s (climb ${FL(req.value)})` });
  });
  it('a partial level answers it too, and the reason says what was asked', () => {
    const { sim, inj, a, req } = levelRequest();
    at(sim, req, 10);
    expect(a.fl).toBeLessThan(req.value - 10); // FL(value - 10) is on the way up
    sim.clearLevel(a.id, req.value - 10);
    expect(settle(sim, inj, 2)).toMatchObject({ state: 'met', t: 10, reason: `answered after 10 s (climb ${FL(req.value - 10)}, requested ${FL(req.value)})` });
  });
  it('"unable" (the reply) answers it', () => {
    const { sim, inj, a, req } = levelRequest();
    at(sim, req, 20);
    sim.answer(a.id, false);
    expect(settle(sim, inj, 2)).toMatchObject({ state: 'met', t: 20, reason: 'answered after 20 s (unable)' });
  });
  it('fail: no answer within the limit is decided at the limit; a clearance after it does not change that', () => {
    const { sim, inj, a, req } = levelRequest();
    at(sim, req, GRADING.CLIMB_REQUEST.answerS + 1);
    expect(inj.result).toMatchObject({ state: 'not met', reason: `no clearance or reply within 60 s (requested ${FL(req.value)})` });
    at(sim, req, 75);
    expect(a.req).toBe(req); // still open: a request lapses after 2 min
    sim.clearLevel(a.id, req.value);
    expect(req).toMatchObject({ answeredAt: req.t + 75 }); // answered for the statistics, after the limit
    expect(inj.result.state).toBe('not met');
  });
  it('fail: a clearance on another subject (a heading) does not answer a level request', () => {
    const { sim, inj, a, req } = levelRequest();
    run(sim, 5);
    sim.turn(a.id, 90);
    expect(a.req).toBe(req);
    expect(settle(sim, inj).state).toBe('not met');
  });
  it('fail: a clearance that did not go out (frequency busy: "say again") does not answer it', () => {
    const { sim, inj, a, req } = levelRequest();
    const b = sim.ac.find(x => x !== a && sim.onFreq(x) && !x.rcf);
    sim.clearLevel(b.id, Math.round(b.cfl) - 20); // busy now
    expect(sim.clearLevel(a.id, req.value)).toMatchObject({ ok: false });
    expect(a.req).toBe(req);
    expect(settle(sim, inj).state).toBe('not met');
  });
  it('counts once: in the statistics as answered, with its response time; a reply afterwards finds nothing open', () => {
    const { sim, a, req } = levelRequest();
    const before = { ...sim.stats };
    at(sim, req, 14);
    sim.clearLevel(a.id, req.value);
    free(sim);
    expect(sim.answer(a.id, true)).toEqual({ ok: false, msg: 'No open request' });
    expect(sim.stats.reqAnswered - before.reqAnswered).toBe(1);
    expect(sim.stats.reqTimeSum - before.reqTimeSum).toBe(14);
  });
  it('the findings follow: none for a request answered in time; a late response says what was asked', () => {
    const ok = levelRequest();
    at(ok.sim, ok.req, 14); ok.sim.clearLevel(ok.a.id, ok.req.value); settle(ok.sim, ok.inj, 2);
    const rec = buildRecord(ok.sim, { country: 'RO', savedAt: '2026-12-18T23:00:00.000Z' });
    expect(findingsOf(rec).filter(f => f.refs.includes('I1'))).toEqual([]);
    const late = levelRequest();
    settle(late.sim, late.inj);
    const f = findingsOf(buildRecord(late.sim, { country: 'RO', savedAt: '2026-12-18T23:00:00.000Z' })).find(x => x.refs.includes('I1'));
    expect(f).toMatchObject({ type: 'late_response', measured: null, text: `Level request: no clearance or reply within 60 s (requested ${FL(late.req.value)}).` });
  });

  describe('weather deviation and direct requests (the pseudo-pilot asks)', () => {
    const asked = (kind, value) => {
      const scn = buildLocalScenario(C, cfg); scn.injects = [];
      const sim = new Sim(C); sim.load(scn);
      run(sim, 20);
      const a = sim.ac.find(x => sim.onFreq(x) && !x.req && !x.rcf);
      expect(sim.pilotRequest(a.id, kind, value)).toEqual({ ok: true });
      return { sim, a, req: a.req };
    };
    const point = sim => Object.keys(C.points).find(k => C.points[k].role === 'I');
    for (const [kind, value] of [['wx', 20], ['direct', null]]) {
      it(`${kind}: answered by a heading or by a direct`, () => {
        for (const clear of [(sim, a) => sim.turn(a.id, (Math.round(a.hdg) + 20) % 360), (sim, a) => sim.direct(a.id, point(sim))]) {
          const { sim, a, req } = asked(kind, value ?? point(null));
          run(sim, 8);
          expect(clear(sim, a)).toMatchObject({ ok: true });
          expect(req).toMatchObject({ answeredAt: req.t + 8 });
          expect(req.answeredBy).toMatch(/^(turn heading \d{3}|direct [A-Z]+)$/);
        }
      });
      it(`${kind}: not answered by a level clearance`, () => {
        const { sim, a, req } = asked(kind, value ?? point(null));
        run(sim, 8);
        sim.clearLevel(a.id, Math.round(a.cfl) - 20);
        expect(a.req).toBe(req);
        expect(req.answeredAt).toBeUndefined();
      });
    }
    it('a heading that answers a deviation lets the aircraft resume its route once clear of the cell', () => {
      const { sim, a } = asked('wx', 20);
      const cell = { x: 0, y: 0, r: 10 }; a.wxAsked = cell;
      sim.turn(a.id, (Math.round(a.hdg) + 20) % 360);
      expect(a.wxCleared).toBe(cell);
    });
  });

  describe('a CB cell built right ahead of an aircraft', () => {
    // the cell of the weather inject, moved in front of one of our aircraft: `ahead` NM from it
    const cellAhead = ahead => {
      const { sim, inj } = fired('WEATHER_CELL');
      const cell = inj.g.cell, a = sim.ac.find(x => sim.onFreq(x) && x.fl > 200 && !x.req && !x.rcf && x.mode === 'nav');
      const h = a.hdg * Math.PI / 180;
      cell.x = a.x + Math.sin(h) * (cell.r + ahead); cell.y = a.y - Math.cos(h) * (cell.r + ahead); cell.vx = 0; cell.vy = 0;
      only(sim, a); // no other aircraft asks around the moved cell
      return { sim, inj, cell, a };
    };
    it('pass: request and deviation in the same seconds (no time to answer): not a request, not a deviation on its own', () => {
      const { sim, cell, a } = cellAhead(8);
      const before = { ...sim.stats };
      run(sim, 2);
      expect(a.mode).toBe('hdg');
      expect(sim.stats.reqs - before.reqs).toBe(0);
      expect(sim.stats.selfDev - before.selfDev).toBe(0);
      expect(cell.selfDevs).toEqual([]);
      expect(sim.logs.some(l => l.text === `${a.cs} deviating for weather (no time to answer the request)`)).toBe(true);
    });
    it(`fail: the request open ${RESPONSES.minAnswerS} s or more, unanswered, when the aircraft turns on its own`, () => {
      const { sim, inj, cell, a } = cellAhead(20); // about 80 s to the turn: past the 30 s, inside the 2 min a request lasts
      run(sim, 2);
      expect(a.req).toMatchObject({ kind: 'wx' });
      for (let i = 0; i < 900 && a.mode === 'nav'; i++) sim.step();
      expect(cell.selfDevs.map(d => d.cs)).toEqual([a.cs]);
      expect(settle(sim, inj)).toMatchObject({ state: 'not met', reason: expect.stringMatching(new RegExp(`^${a.cs} deviated with its request unanswered`)) });
    });
  });
});

describe('nothing answers an event after it has ended', () => {
  it('coordination: once the flight is transferred, a reply to the next sector is refused and does not count', () => {
    const { sim, inj, a } = fired('COORD_REQUEST');
    run(sim, 5);
    expect(sim.transfer(a.id)).toMatchObject({ ok: true });
    expect(sim.answer(a.id, true)).toEqual({ ok: false, msg: `${a.cs} is no longer yours: the next sector's request has lapsed` });
    expect(inj.g.req.answeredAt).toBeUndefined();
    expect(settle(sim, inj).state).toBe('not met');
  });
  it('coordination: a reply while the flight is still yours counts', () => {
    const { sim, inj, a } = fired('COORD_REQUEST');
    run(sim, 5);
    expect(sim.answer(a.id, true)).toEqual({ ok: true });
    expect(inj.g.req.answeredAt).toBe(sim.t);
  });
  it('a level request: after the flight is transferred neither a clearance nor a reply answers it', () => {
    const { sim, inj, a } = fired('CLIMB_REQUEST');
    const req = inj.g.req;
    run(sim, 5);
    sim.transfer(a.id);
    expect(sim.clearLevel(a.id, req.value)).toMatchObject({ ok: false });
    expect(sim.answer(a.id, true)).toMatchObject({ ok: false });
    expect(req.answeredAt).toBeUndefined();
    expect(settle(sim, inj).state).toBe('not met');
  });
  it('a request that lapsed (2 min) is not answered by a clearance after it', () => {
    const { sim, inj, a } = fired('CLIMB_REQUEST');
    const req = inj.g.req;
    for (let i = 0; i < 200 && a.req; i++) sim.step();
    expect(a.req).toBeNull();
    sim.clearLevel(a.id, req.value);
    expect(req.answeredAt).toBeUndefined();
    expect(inj.result.state).toBe('not met');
  });
});


describe('an objective still open when the session ends is not graded', () => {
  // busy.json: MILITARY_TSA fired at 17:00 of a 20 min session and stayed "pending" in the record
  const late = (type, min) => {
    const scn = buildLocalScenario(C, { ...cfg, duration: 20 });
    scn.injects = [{ min, type, text: '' }];
    const sim = new Sim(C);
    sim.load(scn);
    while (!sim.ended) sim.step();
    return { sim, inj: sim.scenario.injects[0] };
  };
  it('busy.json: fired at 17:00, active only 5 min later (22:00), after the 20 min session: not graded', () => {
    const { sim, inj } = late('MILITARY_TSA', 17);
    expect(inj.status).toBe('fired');
    expect(inj.g.zone.at).toBe(1320);
    expect(inj.result).toBeNull();
    expect(sim.timeline.at(-1).text).toBe(`Military area activation · ${inj.target}: not graded (the session ended before ${inj.target} was active)`);
  });
  it('fired at 10:00, active at 15:00: the window was 5 of 10 min when the session ended, not graded unless already failed', () => {
    const { sim, inj } = late('MILITARY_TSA', 10);
    expect(inj.g.zone.at).toBe(900);
    if (inj.result) expect(inj.result.state).toBe('not met');
    else expect(sim.timeline.at(-1).text).toBe(`Military area activation · ${inj.target}: not graded (the session ended 300 s after activation, before the 10 min window closed)`);
  });
  it('pass: a military area with its whole window inside the session (active 10:00 to 20:00) is still judged', () => {
    const { inj } = late('MILITARY_TSA', 5);
    expect(['met', 'not met']).toContain(inj.result.state);
  });
  it('any type: a CB cell fired at 15:00 of 20 min is not graded unless it already failed', () => {
    const { sim, inj } = late('WEATHER_CELL', 15);
    if (inj.result) expect(inj.result.state).toBe('not met');
    else expect(sim.timeline.some(e => /^CB cell and deviations · \w+: not graded \(the session ended \d+ s after it fired, before the 10 min window closed\)$/.test(e.text))).toBe(true);
  });
  it('a result already settled is left as it is, and nothing stays pending', () => {
    const { sim } = late('MILITARY_TSA', 17);
    expect(sim.scenario.injects.filter(i => i.result && i.result.state === 'pending')).toEqual([]);
  });
});

describe('CB cell: the reason says when the request came from another aircraft than the one the inject names', () => {
  // busy.json: "CB cell and deviations · DLH43: not met (DLH2098 deviation request not answered, 05:02)"
  it('the objective says requests from any of your aircraft near the cell count', () => {
    expect(GRADING.WEATHER_CELL.text).toBe('Every deviation request from your aircraft near the cell answered before the aircraft deviates on its own (10 min); the cell is placed ahead of one flight, but any of them may ask');
  });
  it('fail: a request from another aircraft unanswered: the reason names both', () => {
    const { sim, inj } = fired('WEATHER_CELL');
    inj.g.cell.missed.push({ cs: 'DLH2098', t: 302 });
    expect(settle(sim, inj)).toMatchObject({ state: 'not met', reason: `DLH2098 deviation request not answered, 05:02; the cell is ahead of ${inj.target}, and requests from any of your aircraft count` });
    expect(sim.timeline.at(-1).text).toBe(`CB cell and deviations · ${inj.target}: not met (DLH2098 deviation request not answered, 05:02; the cell is ahead of ${inj.target}, and requests from any of your aircraft count)`);
  });
  it('fail: the named aircraft itself: no extra words', () => {
    const { sim, inj } = fired('WEATHER_CELL');
    inj.g.cell.missed.push({ cs: inj.target, t: 302 });
    expect(settle(sim, inj).reason).toBe(`${inj.target} deviation request not answered, 05:02`);
  });
  it('fail: another aircraft deviating on its own: the reason names both', () => {
    const { sim, inj } = fired('WEATHER_CELL');
    inj.g.cell.selfDevs.push({ cs: 'DLH2098', t: 290 });
    expect(settle(sim, inj).reason).toBe(`DLH2098 deviated with its request unanswered, 04:50; the cell is ahead of ${inj.target}, and requests from any of your aircraft count`);
  });
});
