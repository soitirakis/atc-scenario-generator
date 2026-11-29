import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import RO from '../../data/RO/index.js';
import { loadCountry } from '../../src/country.js';
import { Sim, TYPES, ROUTINE, SEPARATION } from '../../src/sim.js';
import { buildLocalScenario } from '../../src/scenario.js';
import { buildRecord, validateRecord, upgradeRecord } from '../../src/records.js';
import { COMPETENCY_NAMES, COMPETENCIES, NOT_OBSERVED } from '../../src/competencies.js';
import { findingsOf, validateFindings, competencySummary, quantity, typeWords, FINDINGS, FINDING_TYPES, RESPONSE_LIMITS } from '../../src/findings.js';

// tests/fixtures/findings-record.json: a version 3 record (ARGES, 20 min, seed 4127) with its header
// and scenario from session-record.json and hand-written events, clearances, injects and STCA alerts,
// so the findings can be worked out by hand. Each finding type has at least one entry that gives a
// finding and one that does not.
//
//   id   t     type                     rests on    aircraft            measured        limit
//   F1   60    stca_unresolved          S1 E4       ROT344 UAE1839      121 s (60->181) 120 s; ends in the loss at 181
//   F2   61    late_assume              E1 C1       THY2799             70 s            60 s  (marked at 61 = called at 0 + 60 + 1; assumed at 70)
//   F3   75    say_again                C2          THY2799             -               -     ("blocked": climb FL360 on a busy frequency)
//   F4   94    late_assume              E2          WZZ206              -               60 s  (never assumed)
//   F5   181   los                      E4 S1       ROT344 UAE1839      0.08 NM, 300 ft 5 NM, 1000 ft
//   F6   192   late_transfer            E5          THY2605             -               -
//   F7   192   wrong_xfl                E6          THY2605             FL340           FL110 (no transfer clearance at 192)
//   F8   302   inject_objective_missed  I1 E7       THY2605 ROT344      122 s           CB cell: no response time limit
//   F9   400   wrong_xfl                E8 C5       THY1146             FL240           FL350
//   F10  661   late_response            I2 E11      UAE1839             - (none)        60 s  (level bust, not re-cleared)
//   F11  750   inject_objective_missed  I3 E13      ROT344 WZZ605       20 s            ack within 30 s was met; the STCA was not
//   F12  900   stca_unresolved          S4          DLH65 LOT688        130 s (900->1030) 120 s
//   F13  1060  stca_unresolved          S5          BAW10 SWR20         140 s (to the end, 1200) 120 s
//   F14  1165  late_response            I5 E18      WZZ605              85 s            60 s
//
// No finding: S2 (90 s, resolved), S3 (not our traffic), C4 (the pseudo-pilot's own "say again"),
// C9 ("unable"), I4 (met), I6 (still pending), the late assume of THY2799 counted once.
//
// Per competency (FINDINGS.summary order), findings and the injects graded for it:
//   Situational Awareness            3: late_assume x2, late_response (level bust)      injects 0 met, 1 not met (I2)
//   Separation & Conflict Resolution 4: stca_unresolved x3, los                          injects none
//   Traffic & Capacity Management    0                                                   injects none
//   Communication                    1: say_again                                        injects none
//   Coordination                     4: late_transfer, wrong_xfl x2, late_response (I5) injects 0 met, 1 not met (I5; I6 pending)
//   Management of Non-routine Sit.   2: inject_objective_missed x2 (I1, I3)              injects 0 met, 2 not met
//   Workload Management              0                                                   injects 1 met (I4)
const fixture = JSON.parse(fs.readFileSync(new URL('../fixtures/findings-record.json', import.meta.url), 'utf8'));
const C = loadCountry(RO), countries = { RO: C };
const F = findingsOf(fixture);
const row = f => [f.id, f.t, f.type, f.refs.join(' '), f.aircraft.join(' ')];
const byType = (fs, type) => fs.filter(f => f.type === type);
const copy = () => structuredClone(fixture);

describe('the fixture record', () => {
  it('is a valid version 3 record', () => {
    expect(validateRecord(fixture, countries)).toEqual({ ok: true, record: fixture });
  });
});

describe('settings and maps', () => {
  it('a competency for every finding type; the inject types take theirs from injectCompetency', () => {
    const own = Object.keys(FINDING_TYPES).filter(t => !['late_response', 'inject_objective_missed'].includes(t));
    expect(Object.keys(FINDINGS.competency).sort()).toEqual(own.sort());
    expect(Object.keys(FINDINGS.injectCompetency).sort()).toEqual(Object.keys(TYPES).sort());
  });
  it('every competency is one of the seven in the summary, from the ICAO names, never an unobserved one', () => {
    expect(FINDINGS.summary).toEqual(['Situational Awareness', 'Separation & Conflict Resolution', 'Traffic & Capacity Management', 'Communication', 'Coordination', 'Management of Non-routine Situations', 'Workload Management']);
    for (const c of [...Object.values(FINDINGS.competency), ...Object.values(FINDINGS.injectCompetency)]) {
      expect(FINDINGS.summary).toContain(c);
      expect(COMPETENCY_NAMES).toContain(c);
      expect(NOT_OBSERVED).not.toContain(c);
    }
  });
  it('an inject finding\'s competency is one its inject type exercises (the exercise brief\'s COMPETENCIES)', () => {
    for (const t of Object.keys(TYPES)) expect(COMPETENCIES[t], t).toContain(FINDINGS.injectCompetency[t]);
  });
  it('response time limits come from GRADING and CIVMIL', () => {
    expect(Object.fromEntries(Object.entries(RESPONSE_LIMITS).map(([t, l]) => [t, l.s]))).toEqual({ LEVEL_BUST: 60, CLIMB_REQUEST: 60, COORD_REQUEST: 60, EMERGENCY_DESCENT: 30, LATE_TRANSFER: 30, COMLOSS: 120, OAT_FORMATION: 60 });
  });
});

describe('findings from the fixture record', () => {
  it('the fourteen findings worked out in the header, in time order', () => {
    expect(F.map(row)).toEqual([
      ['F1', 60, 'stca_unresolved', 'S1 E4', 'ROT344 UAE1839'],
      ['F2', 61, 'late_assume', 'E1 C1', 'THY2799'],
      ['F3', 75, 'say_again', 'C2', 'THY2799'],
      ['F4', 94, 'late_assume', 'E2', 'WZZ206'],
      ['F5', 181, 'los', 'E4 S1', 'ROT344 UAE1839'],
      ['F6', 192, 'late_transfer', 'E5', 'THY2605'],
      ['F7', 192, 'wrong_xfl', 'E6', 'THY2605'],
      ['F8', 302, 'inject_objective_missed', 'I1 E7', 'THY2605 ROT344'],
      ['F9', 400, 'wrong_xfl', 'E8 C5', 'THY1146'],
      ['F10', 661, 'late_response', 'I2 E11', 'UAE1839'],
      ['F11', 750, 'inject_objective_missed', 'I3 E13', 'ROT344 WZZ605'],
      ['F12', 900, 'stca_unresolved', 'S4', 'DLH65 LOT688'],
      ['F13', 1060, 'stca_unresolved', 'S5', 'BAW10 SWR20'],
      ['F14', 1165, 'late_response', 'I5 E18', 'WZZ605']
    ]);
  });
  it('every finding passes validateFindings: its refs are ids in the record that name its aircraft', () => {
    expect(validateFindings(F, fixture)).toEqual({ ok: true });
  });
  it('each finding has its label, competency and a sentence', () => {
    for (const f of F) {
      expect(f.label).toBe(FINDING_TYPES[f.type]);
      expect(FINDINGS.summary).toContain(f.competency);
      expect(f.text).toMatch(/^.+\.$/);
    }
  });

  describe('late_assume', () => {
    it('fail: assumed 70 s after it was transferred and in the sector, limit ROUTINE.assumeGraceS', () => {
      expect(F[1]).toMatchObject({ measured: { value: 70, unit: 's' }, limit: { value: ROUTINE.assumeGraceS, unit: 's', source: 'ROUTINE.assumeGraceS' }, competency: 'Situational Awareness' });
      expect(F[1].text).toBe('THY2799 assumed 70 s after it was transferred and in the sector (limit 60 s).');
    });
    it('fail: never assumed, so nothing measured', () => {
      expect(F[3]).toMatchObject({ measured: null, text: 'WZZ206 in the sector and not assumed within 60 s; never assumed.' });
    });
    it('pass: an assume on time leaves no mark, so no finding', () => {
      const r = copy(); r.timeline = r.timeline.filter(e => !/^Late assume/.test(e.text));
      expect(byType(findingsOf(r), 'late_assume')).toEqual([]);
    });
  });

  describe('late_transfer', () => {
    it('fail: left the sector still assumed', () => {
      expect(F[5]).toMatchObject({ type: 'late_transfer', aircraft: ['THY2605'], measured: null, competency: 'Coordination' });
    });
    it('pass: without the mark, none', () => {
      const r = copy(); r.timeline = r.timeline.filter(e => !/^Late transfer/.test(e.text));
      expect(byType(findingsOf(r), 'late_transfer')).toEqual([]);
    });
  });

  describe('wrong_xfl', () => {
    it('fail: the cleared level at transfer against the agreed exit level, with the transfer clearance when there is one', () => {
      expect(F[6]).toMatchObject({ measured: { value: 340, unit: 'FL' }, limit: { value: 110, unit: 'FL' }, refs: ['E6'] });
      expect(F[8]).toMatchObject({ measured: { value: 240, unit: 'FL' }, limit: { value: 350, unit: 'FL' }, refs: ['E8', 'C5'] });
      expect(F[8].text).toBe('THY1146 transferred at FL240; the agreed exit level was FL350.');
    });
    it('pass: a transfer at the agreed level has no mark', () => {
      const r = copy(); r.timeline = r.timeline.filter(e => !/^Wrong exit level/.test(e.text));
      expect(byType(findingsOf(r), 'wrong_xfl')).toEqual([]);
    });
  });

  describe('los', () => {
    it('fail: the closest distances from the alert log against the minima', () => {
      expect(F[4]).toMatchObject({ measured: { value: 0.08, unit: 'NM', ft: 300 }, limit: { value: SEPARATION.lateralNM, unit: 'NM', ft: 1000 }, competency: 'Separation & Conflict Resolution' });
      expect(F[4].text).toBe('ROT344 / UAE1839: 0.1 NM and 300 ft at the closest; minima 5 NM or 1000 ft.');
    });
    it('a record without the alert log (version 2): the loss, without distances', () => {
      const r = copy(); r.alerts = [];
      const f = byType(findingsOf(r), 'los')[0];
      expect(f).toMatchObject({ refs: ['E4'], measured: null });
      expect(f.text).toMatch(/no alert log/);
    });
    it('pass: no loss, no finding', () => {
      const r = copy(); r.timeline = r.timeline.filter(e => !/^Loss of separation/.test(e.text));
      expect(byType(findingsOf(r), 'los')).toEqual([]);
    });
  });

  describe('stca_unresolved', () => {
    it('fail: a prediction that ends in a loss, one shown 130 s, one still shown at the end after 140 s', () => {
      expect(byType(F, 'stca_unresolved').map(f => [f.refs[0], f.measured.value])).toEqual([['S1', 121], ['S4', 130], ['S5', 140]]);
      expect(F[0].text).toBe('STCA predicted ROT344 / UAE1839 121 s before separation was lost.');
      expect(F[11].text).toBe('STCA predicted DLH65 / LOT688 for 130 s without it being resolved (limit 120 s).');
    });
    it('pass: resolved within the limit (S2, 90 s), or not our traffic (S3)', () => {
      expect(F.some(f => f.refs.includes('S2') || f.refs.includes('S3'))).toBe(false);
    });
    it('the limit is a setting: at 150 s only the one ending in a loss is left', () => {
      expect(byType(findingsOf(fixture, { stcaUnresolvedS: 150 }), 'stca_unresolved').map(f => f.refs[0])).toEqual(['S1']);
    });
  });

  describe('say_again', () => {
    it('fail: a clearance on a busy frequency ("blocked")', () => {
      expect(F[2]).toMatchObject({ refs: ['C2'], competency: 'Communication', text: '"climb FL360" to THY2799 while the frequency was busy: the pilot asked to say again.' });
    });
    it('pass: the pseudo-pilot\'s own "say again", "unable" and clearances that went through are not findings', () => {
      expect(byType(F, 'say_again')).toHaveLength(1);
      expect(byType(findingsOf(fixture, { sayAgainResults: ['blocked', 'say again'] }), 'say_again').map(f => f.refs[0])).toEqual(['C2', 'C4']);
    });
  });

  describe('late_response', () => {
    it('fail: answered after the limit (85 s against 60 s), or never (measured null)', () => {
      expect(F[13]).toMatchObject({ measured: { value: 85, unit: 's' }, limit: { value: 60, unit: 's', source: 'GRADING.COORD_REQUEST.answerS' }, competency: 'Coordination' });
      expect(F[9]).toMatchObject({ measured: null, limit: { value: 60, source: 'GRADING.LEVEL_BUST.reclearS' }, competency: 'Situational Awareness' });
    });
    it('pass: answered within the limit (I4, met after 30 s)', () => {
      expect(F.some(f => f.refs.includes('I4'))).toBe(false);
    });
  });

  describe('inject_objective_missed', () => {
    it('fail: an objective with no response time (CB cell), or missed for another reason after a timely response (emergency: STCA)', () => {
      expect(F[7]).toMatchObject({ measured: { value: 122 }, limit: { value: null, source: expect.stringMatching(/^GRADING\.WEATHER_CELL: Every deviation request/) }, competency: 'Management of Non-routine Situations' });
      expect(F[10]).toMatchObject({ measured: { value: 20 }, competency: 'Management of Non-routine Situations' });
      expect(F[10].text).toBe('Emergency descent (7700): STCA with WZZ605 at FL250, 12:30.');
    });
    it('pass: met or still pending (I4, I6)', () => {
      expect(F.some(f => f.refs.includes('I4') || f.refs.includes('I6'))).toBe(false);
    });
  });
});

describe('validateFindings', () => {
  it('an id that is not in the record, a duplicate id, an unknown type or competency', () => {
    const bad = structuredClone(F);
    bad[0].refs = ['S99']; bad[1].id = 'F1'; bad[2].type = 'rudeness'; bad[3].competency = 'Charm';
    expect(validateFindings(bad, fixture).errors).toEqual([
      'F1: "S99" is not an id in the record.',
      'F1: ROT344 is in none of the entries it refers to.',
      'F1: UAE1839 is in none of the entries it refers to.',
      'Finding 2: id F1 is used twice.',
      'F3: unknown type "rudeness".',
      'F4: unknown competency "Charm".'
    ]);
  });
  it('an aircraft that none of its entries names, a finding with no refs, a bad id or time', () => {
    const bad = structuredClone(F);
    bad[1].aircraft = ['KLM999']; bad[2].refs = []; bad[3].id = 'X4'; bad[4].t = 'soon';
    expect(validateFindings(bad, fixture).errors).toEqual([
      'F2: KLM999 is in none of the entries it refers to.',
      'F3: refs must list at least one id from the record.',
      'Finding 4: id must be F and a number.',
      'F5: t must be a number of seconds.'
    ]);
    expect(validateFindings('none', fixture).errors).toEqual(['findings must be a list.']);
  });
});

describe('per-competency summary', () => {
  it('counts the findings and the graded injects per competency, as worked out in the header; no score', () => {
    const s = competencySummary(F, fixture);
    expect(s.map(c => [c.name, c.findings, c.injectsMet, c.injectsNotMet])).toEqual([
      ['Situational Awareness', 3, 0, 1],
      ['Separation & Conflict Resolution', 4, 0, 0],
      ['Traffic & Capacity Management', 0, 0, 0],
      ['Communication', 1, 0, 0],
      ['Coordination', 4, 0, 1],
      ['Management of Non-routine Situations', 2, 0, 2],
      ['Workload Management', 0, 1, 0]
    ]);
    expect(s[0].byType).toEqual({ late_assume: 2, late_response: 1 });
    expect(s[1].byType).toEqual({ stca_unresolved: 3, los: 1 });
    expect(Object.keys(s[0]).sort()).toEqual(['byType', 'findings', 'injectsMet', 'injectsNotMet', 'name']);
    expect(s.reduce((n, c) => n + c.findings, 0)).toBe(F.length);
  });
});

describe('records from the simulator', () => {
  it('a whole session without a controller: every finding is valid against its record', () => {
    const sim = new Sim(C);
    sim.load(buildLocalScenario(C, { sector: 'ARG', difficulty: 'advanced', duration: 30, seed: 4127, objective: 'Level bust and weather.' }));
    while (!sim.ended) sim.step();
    const rec = buildRecord(sim, { country: 'RO', savedAt: '2026-11-29T10:00:00.000Z' });
    const fs = findingsOf(rec);
    expect(validateFindings(fs, rec)).toEqual({ ok: true });
    // what the record counts, the findings count too
    expect(byType(fs, 'los')).toHaveLength(rec.stats.losCount);
    expect(byType(fs, 'late_assume')).toHaveLength(rec.stats.lateAssume);
    expect(byType(fs, 'late_transfer')).toHaveLength(rec.stats.lateXfer);
    expect(byType(fs, 'wrong_xfl')).toHaveLength(rec.stats.wrongXfl);
    for (const f of byType(fs, 'los')) expect(f.measured.value).toBeLessThan(SEPARATION.lateralNM);
  }, 60_000);
  it('a version 2 record (no ids, no alerts) gets findings too, against its upgraded ids', () => {
    const v2 = { ...copy(), schemaVersion: 2 };
    for (const k of ['timeline', 'clearances', 'injects']) v2[k] = v2[k].map(({ id, ...x }) => x);
    delete v2.alerts;
    const fs = findingsOf(v2);
    expect(validateFindings(fs, v2)).toEqual({ ok: true });
    expect(byType(fs, 'stca_unresolved')).toEqual([]);
    expect(fs.map(f => f.refs.join(' '))).toEqual(findingsOf(upgradeRecord(v2)).map(f => f.refs.join(' ')));
  });
});

describe('words for the views', () => {
  it('quantities: seconds, flight levels, distance with height, none', () => {
    expect([quantity({ value: 70, unit: 's' }), quantity({ value: 90, unit: 'FL' }), quantity({ value: 0.08, unit: 'NM', ft: 300 }), quantity({ value: 5, unit: 'NM', ft: null }), quantity(null), quantity({ value: null })])
      .toEqual(['70 s', 'FL090', '0.08 NM / 300 ft', '5 NM', '—', '—']);
  });
  it('finding types in running text keep acronyms', () => {
    expect([typeWords('late_assume'), typeWords('stca_unresolved'), typeWords('los')]).toEqual(['late assume', 'STCA alert not resolved', 'loss of separation']);
  });
});

