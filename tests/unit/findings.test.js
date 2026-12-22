import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import RO from '../../data/RO/index.js';
import { loadCountry } from '../../src/country.js';
import { Sim, TYPES, ROUTINE, SEPARATION } from '../../src/sim.js';
import { buildLocalScenario } from '../../src/scenario.js';
import { buildRecord, validateRecord, upgradeRecord, SCHEMA_VERSION } from '../../src/records.js';
import { COMPETENCY_NAMES, COMPETENCIES, NOT_OBSERVED } from '../../src/competencies.js';
import { findingsOf, validateFindings, competencySummary, alertResponses, summaryWords, quantity, typeWords, FINDINGS, FINDING_TYPES, RESPONSE_LIMITS } from '../../src/findings.js';

// tests/fixtures/findings-record.json: a version 4 record (ARGES, 20 min, seed 4127) with its header
// and scenario from session-record.json and hand-written events, clearances, injects and STCA alerts,
// so the findings can be worked out by hand. Each finding type has at least one entry that gives a
// finding and one that does not.
//
//   id   t     type                     rests on    aircraft            measured        limit
//   F1   60    stca_unresolved          S1 C4 E4    ROT344 UAE1839      40 s            60 s  (cleared in time, but separation lost at 181)
//   F2   61    late_assume              E1 C1       THY2799             70 s            60 s  (marked at 61 = called at 0 + 60 + 1; assumed at 70)
//   F3   75    say_again                C2          THY2799             -               -     ("blocked": climb FL360 on a busy frequency)
//   F4   94    late_assume              E2          WZZ206              -               60 s  (never assumed)
//   F5   181   los                      E4 S1       ROT344 UAE1839      0.08 NM, 300 ft 5 NM, 1000 ft
//   F6   192   late_transfer            E5          THY2605             -               -
//   F7   192   wrong_xfl                E6          THY2605             FL340           FL110 (no transfer clearance at 192)
//   F8   302   inject_objective_missed  I1 E7       THY2605 ROT344      122 s           CB cell: no response time limit
//   F9   400   wrong_xfl                E8 C6       THY1146             FL240           FL350
//   F10  661   late_response            I2 E11      UAE1839             - (none)        60 s  (level bust, not re-cleared)
//   F11  750   inject_objective_missed  I3 E13      ROT344 WZZ605       20 s            ack within 30 s was met; the STCA was not
//   F12  900   stca_unresolved          S5          DLH65 LOT688        - (none)        60 s  (still showing at 960, ends 1030)
//   F13  1060  stca_unresolved          S6 C10      BAW10 SWR20         70 s            60 s  (SWR20 turn heading 200 at 1130)
//   F14  1165  late_response            I5 E18      WZZ605              85 s            60 s
//
// STCA response time: from the alert's start to the first clearance to either aircraft that went
// through and moves an aircraft (not an assume, transfer, acknowledgement; not "say again" or "unable").
// No finding:
//   S2 (KLM5 / AUA7, 300-330): no clearance, but it ended after 30 s, before the limit, with no loss;
//   S3 (THY2536 / WZZ605, 500-620): C7 climb FL370 after 10 s, still showing at 120 s: answered in time;
//   S4: not our traffic; C5: the pseudo-pilot's own "say again"; C12: "unable"; I4 met; I6 pending.
//   S7 (KLM88 / TAP77, from 1100, still showing at the end): neither aircraft on our frequency until
//   1150 (clearableAt); C13 turn at 1195 is 45 s from then: answered in time. Counted from the alert's
//   start it would be 95 s, a finding: the trainee could not clear either aircraft before 1150.
//
// Per competency, the ten names in order. Findings by their competency; inject objectives counted
// for every competency the inject type exercises (COMPETENCIES, as in the exercise brief):
//   Situational Awareness              3 (late_assume 2, late_response 1)     I2 not met, I6 pending: 0 met, 1 not met, 1 not graded
//   Traffic & Capacity Management      0                                      I4 met, I5 not met, I6: 1 met, 1 not met, 1 not graded
//   Separation & Conflict Resolution   4 (stca_unresolved 3, los 1)           I1 I2 I3 not met, I4 met, I6: 1 met, 3 not met, 1 not graded
//   Communication                      1 (say_again)                          none
//   Coordination                       4 (late_transfer 1, wrong_xfl 2, late_response 1)   I5 not met, I6: 0 met, 1 not met, 1 not graded
//   Management of Non-routine Sit.     2 (inject_objective_missed 2)          I1 I3 not met: 0 met, 2 not met
//   Problem Solving & Decision Making  0                                      I1 I3 not met: 0 met, 2 not met
//   Workload Management                0                                      I1 not met, I4 met: 1 met, 1 not met
//   Teamwork, Self-Management & Continuous Development: not observed by the simulator
// Every other competency is exercised here; one with no findings and no objectives would be
// "not exercised in this session" (tested on a record without injects).
const fixture = JSON.parse(fs.readFileSync(new URL('../fixtures/findings-record.json', import.meta.url), 'utf8'));
const C = loadCountry(RO), countries = { RO: C };
const F = findingsOf(fixture);
const row = f => [f.id, f.t, f.type, f.refs.join(' '), f.aircraft.join(' ')];
const byType = (fs, type) => fs.filter(f => f.type === type);
const copy = () => structuredClone(fixture);

describe('the fixture record', () => {
  it('is a valid version 4 record, opened as the current version with its start control not logged', () => {
    expect(validateRecord(fixture, countries)).toEqual({ ok: true, record: { ...fixture, schemaVersion: SCHEMA_VERSION, startControl: 'not logged', aiDebrief: null, replay: null, views: [], savedVersion: 4 } });
    expect(fixture.schemaVersion).toBe(4);
  });
});

describe('settings and maps', () => {
  it('a competency for every finding type; the inject types take theirs from injectCompetency', () => {
    const own = Object.keys(FINDING_TYPES).filter(t => !['late_response', 'inject_objective_missed'].includes(t));
    expect(Object.keys(FINDINGS.competency).sort()).toEqual(own.sort());
    expect(Object.keys(FINDINGS.injectCompetency).sort()).toEqual(Object.keys(TYPES).sort());
  });
  it('every finding competency is one of the ICAO names, never an unobserved one', () => {
    for (const c of [...Object.values(FINDINGS.competency), ...Object.values(FINDINGS.injectCompetency)]) {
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
      ['F1', 60, 'stca_unresolved', 'S1 C4 E4', 'ROT344 UAE1839'],
      ['F2', 61, 'late_assume', 'E1 C1', 'THY2799'],
      ['F3', 75, 'say_again', 'C2', 'THY2799'],
      ['F4', 94, 'late_assume', 'E2', 'WZZ206'],
      ['F5', 181, 'los', 'E4 S1', 'ROT344 UAE1839'],
      ['F6', 192, 'late_transfer', 'E5', 'THY2605'],
      ['F7', 192, 'wrong_xfl', 'E6', 'THY2605'],
      ['F8', 302, 'inject_objective_missed', 'I1 E7', 'THY2605 ROT344'],
      ['F9', 400, 'wrong_xfl', 'E8 C6', 'THY1146'],
      ['F10', 661, 'late_response', 'I2 E11', 'UAE1839'],
      ['F11', 750, 'inject_objective_missed', 'I3 E13', 'ROT344 WZZ605'],
      ['F12', 900, 'stca_unresolved', 'S5', 'DLH65 LOT688'],
      ['F13', 1060, 'stca_unresolved', 'S6 C10', 'BAW10 SWR20'],
      ['F14', 1165, 'late_response', 'I5 E18', 'WZZ605']
    ]);
  });
  it('every finding passes validateFindings: its refs are ids in the record that name its aircraft', () => {
    expect(validateFindings(F, fixture)).toEqual({ ok: true });
  });
  it('each finding has its label, competency and a sentence', () => {
    for (const f of F) {
      expect(f.label).toBe(FINDING_TYPES[f.type]);
      expect(COMPETENCY_NAMES).toContain(f.competency);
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
      expect(F[8]).toMatchObject({ measured: { value: 240, unit: 'FL' }, limit: { value: 350, unit: 'FL' }, refs: ['E8', 'C6'] });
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
    // an alert on our traffic from 0 to `end` (null: still showing at the end, 1200), with clearances [t, cs, text, result]
    // clearable: seconds after 600 from which the trainee could clear either aircraft (0: at once)
    const one = (end, clearances = [], losAt = null, clearable = 0) => {
      const r = copy();
      r.alerts = [{ id: 'S1', a: 'AAA1', b: 'BBB2', t: 600, predAt: 600, losAt, end, minNM: losAt === null ? null : 3, minFt: losAt === null ? null : 500, vminFt: 1000, ours: true, clearableAt: 600 + clearable }];
      r.clearances = clearances.map(([t, cs, text, result = 'ok'], k) => ({ id: `C${k + 1}`, t: 600 + t, cs, text, result }));
      r.timeline = losAt === null ? [] : [{ id: 'E1', t: losAt, text: 'Loss of separation AAA1 / BBB2', cls: 'a' }];
      r.injects = [];
      return byType(findingsOf(r), 'stca_unresolved');
    };
    it('the response time is the alert start to the first clearance to either aircraft, shown in the finding', () => {
      expect(byType(F, 'stca_unresolved').map(f => [f.refs.join(' '), f.measured && f.measured.value])).toEqual([['S1 C4 E4', 40], ['S5', null], ['S6 C10', 70]]);
      expect(F[0].text).toBe('STCA ROT344 / UAE1839: first clearance after 40 s (UAE1839 descend FL300); separation was lost at 03:01.');
      expect(F[11].text).toBe('STCA DLH65 / LOT688: no clearance to either aircraft before the alert ended.');
      expect(F[12].text).toBe('STCA BAW10 / SWR20: first clearance after 70 s (SWR20 turn heading 200), limit 60 s.');
      expect(F[12].limit).toEqual({ value: 60, unit: 's', source: 'FINDINGS.stcaResponseS' });
    });
    it('pass: a good clearance at 10 s, alert still showing at 120 s: no finding', () => {
      expect(one(720, [[10, 'BBB2', 'climb FL370']])).toEqual([]);
      expect(F.some(f => f.refs.includes('S3'))).toBe(false); // the same case in the fixture
    });
    it('pass: a clearance right at the limit (60 s)', () => {
      expect(one(null, [[60, 'AAA1', 'turn heading 090']])).toEqual([]);
    });
    it('pass: no clearance, but the alert ended before the limit with no loss', () => {
      expect(one(630)).toEqual([]);
      expect(F.some(f => f.refs.includes('S2'))).toBe(false);
    });
    it('fail: no clearance within 60 s while the alert still shows (ended later, or still showing at the end)', () => {
      expect(one(700).map(f => f.measured)).toEqual([null]);
      expect(one(null).map(f => f.measured)).toEqual([null]);
    });
    it('fail: the first clearance after the limit (61 s)', () => {
      expect(one(null, [[61, 'AAA1', 'turn heading 090']]).map(f => f.measured.value)).toEqual([61]);
    });
    it('what is not a response: an assume or a transfer, a clearance that did not go through, one to another aircraft', () => {
      expect(one(null, [[5, 'AAA1', 'assume'], [6, 'BBB2', 'transfer at FL350'], [7, 'AAA1', 'climb FL370', 'blocked'], [8, 'CCC3', 'climb FL370'], [9, 'BBB2', 'descend FL300', 'unable']]).map(f => [f.refs.join(' '), f.measured])).toEqual([['S1', null]]);
    });
    it('fail: a loss of separation, even after a clearance in time; and with no clearance at all', () => {
      expect(one(900, [[10, 'AAA1', 'turn heading 090']], 700).map(f => [f.refs.join(' '), f.measured.value, f.text])).toEqual([['S1 C1 E1', 10, 'STCA AAA1 / BBB2: first clearance after 10 s (AAA1 turn heading 090); separation was lost at 11:40.']]);
      expect(one(640, [], 620).map(f => f.text)).toEqual(['STCA AAA1 / BBB2: no clearance before separation was lost at 10:20.']);
    });
    it('pass: not our traffic (S4)', () => {
      expect(F.some(f => f.refs.includes('S4'))).toBe(false);
      expect(alertResponses(fixture).map(x => x.alert.id)).toEqual(['S1', 'S2', 'S3', 'S5', 'S6', 'S7']);
    });
    describe('only a clearance before the alert ended is its response', () => {
      // los.json: ROT344 / UAE1839, alert 00:01-05:01, separation lost at 03:01; C10 "UAE1839 descend FL360" at 10:51
      const losJson = () => {
        const r = copy();
        r.alerts = [{ id: 'S1', a: 'ROT344', b: 'UAE1839', t: 1, predAt: 1, losAt: 181, end: 301, minNM: 0.08, minFt: 0, vminFt: 1000, ours: true, clearableAt: 1 }];
        r.timeline = [{ id: 'E1', t: 181, text: 'Loss of separation ROT344 / UAE1839', cls: 'a' }];
        r.clearances = [{ id: 'C10', t: 651, cs: 'UAE1839', text: 'descend FL360', result: 'ok' }];
        r.injects = [];
        return r;
      };
      it('fail: the los.json case: C10 at 10:51 came after the alert ended (05:01) and is not its response', () => {
        const r = losJson();
        expect(alertResponses(r)).toEqual([{ alert: r.alerts[0], from: 1, until: 301, response: null }]);
        expect(byType(findingsOf(r), 'stca_unresolved').map(f => [f.refs.join(' '), f.measured, f.text])).toEqual([
          ['S1 E1', null, 'STCA ROT344 / UAE1839: no clearance before separation was lost at 03:01.']
        ]);
      });
      it('a clearance after the loss of separation but while the alert still showed: measured, after saying the loss came first', () => {
        const r = losJson(); r.clearances[0].t = 200;
        expect(byType(findingsOf(r), 'stca_unresolved').map(f => [f.refs.join(' '), f.measured.value, f.text])).toEqual([
          ['S1 C10 E1', 199, 'STCA ROT344 / UAE1839: no clearance before separation was lost at 03:01; first clearance after 199 s (UAE1839 descend FL360).']
        ]);
      });
      it('pass: a clearance before the loss and in time is the response, the loss is still a finding', () => {
        const r = losJson(); r.clearances[0].t = 40;
        expect(byType(findingsOf(r), 'stca_unresolved').map(f => [f.measured.value, f.text])).toEqual([[39, 'STCA ROT344 / UAE1839: first clearance after 39 s (UAE1839 descend FL360); separation was lost at 03:01.']]);
      });
      it('fail: no loss, and the only clearance after the alert ended: no clearance before the alert ended', () => {
        expect(one(700, [[100, 'AAA1', 'turn heading 090'], [130, 'BBB2', 'climb FL370']]).map(f => [f.refs.join(' '), f.measured, f.text])).toEqual([
          ['S1', null, 'STCA AAA1 / BBB2: no clearance to either aircraft before the alert ended.']
        ]);
      });
      it('a clearance in the very second the alert stopped showing came after it', () => {
        expect(one(700, [[100, 'AAA1', 'turn heading 090']])).toHaveLength(1); // 600 + 100 = the end: not a response
        expect(one(700, [[99, 'AAA1', 'turn heading 090']]).map(f => f.measured.value)).toEqual([99]); // one second before: late, but the response
      });
      it('an alert still open at the end of the session: until the session ended', () => {
        const r = copy();
        r.alerts = [{ id: 'S1', a: 'AAA1', b: 'BBB2', t: 1000, predAt: 1000, losAt: null, end: null, minNM: null, minFt: null, vminFt: 1000, ours: true, clearableAt: 1000 }];
        r.clearances = []; r.timeline = []; r.injects = [];
        expect(byType(findingsOf(r), 'stca_unresolved').map(f => f.text)).toEqual(['STCA AAA1 / BBB2: no clearance to either aircraft before the session ended.']);
        expect(alertResponses(r)[0].until).toBe(r.elapsedS);
      });
    });
    describe('the response time counts from when the trainee can clear either aircraft', () => {
      it('pass: on our frequency 50 s into the alert, cleared 40 s later (90 s after the alert): in time', () => {
        expect(one(null, [[90, 'AAA1', 'turn heading 090']], null, 50)).toEqual([]);
        expect(F.some(f => f.refs.includes('S7'))).toBe(false); // the same case in the fixture
      });
      it('fail: on our frequency 50 s into the alert, cleared 61 s later: a finding of 61 s, saying from when', () => {
        const [f] = one(null, [[111, 'AAA1', 'turn heading 090']], null, 50);
        expect(f.measured).toMatchObject({ value: 61, unit: 's' });
        expect(f.text).toBe('STCA AAA1 / BBB2: first clearance after 61 s (AAA1 turn heading 090), counted from 10:50 when one of them was first on your frequency, limit 60 s.');
      });
      it('pass: no clearance, and the alert ended 60 s after the trainee could first act: not yet over the limit', () => {
        expect(one(710, [], null, 50)).toEqual([]); // 110 s from the alert's start, 60 s from 10:50
      });
      it('fail: no clearance while still showing 61 s after the trainee could first act', () => {
        expect(one(711, [], null, 50).map(f => f.text)).toEqual(['STCA AAA1 / BBB2: no clearance to either aircraft before the alert ended, counted from 10:50 when one of them was first on your frequency.']);
      });
      it('a record without clearableAt (version 3) counts from the alert\'s start, as before', () => {
        const r = copy(); r.schemaVersion = 3; r.alerts = r.alerts.map(({ clearableAt, ...a }) => a);
        expect(byType(findingsOf(r), 'stca_unresolved').map(f => [f.refs.join(' '), f.measured && f.measured.value])).toEqual([['S1 C4 E4', 40], ['S5', null], ['S6 C10', 70], ['S7 C13', 95]]);
      });
    });
    it('the limit is a setting: at 75 s the clearance after 70 s is in time', () => {
      expect(byType(findingsOf(fixture, { stcaResponseS: 75 }), 'stca_unresolved').map(f => f.refs[0])).toEqual(['S1', 'S5']);
    });
    it('every alert on our traffic has its response, also within the limit', () => {
      expect(alertResponses(fixture).map(x => [x.alert.id, x.response && x.response.s, x.response && x.response.clearance.id])).toEqual([
        ['S1', 40, 'C4'], ['S2', null, null], ['S3', 10, 'C7'], ['S5', null, null], ['S6', 70, 'C10'], ['S7', 45, 'C13']
      ]);
      expect(alertResponses(fixture).find(x => x.alert.id === 'S7').from).toBe(1150);
    });
  });

  describe('say_again', () => {
    it('fail: a clearance on a busy frequency ("blocked")', () => {
      expect(F[2]).toMatchObject({ refs: ['C2'], competency: 'Communication', text: '"climb FL360" to THY2799 while the frequency was busy: the pilot asked to say again.' });
    });
    it('pass: the pseudo-pilot\'s own "say again", "unable" and clearances that went through are not findings', () => {
      expect(byType(F, 'say_again')).toHaveLength(1);
      expect(byType(findingsOf(fixture, { sayAgainResults: ['blocked', 'say again'] }), 'say_again').map(f => f.refs[0])).toEqual(['C2', 'C5']);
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
  it('the ten names in the exercise brief\'s order, with findings, inject objectives and status, as worked out in the header; no score', () => {
    const s = competencySummary(F, fixture);
    expect(s.map(c => c.name)).toEqual(COMPETENCY_NAMES);
    expect(s.map(c => [c.status, c.findings, c.injects, c.injectsMet, c.injectsNotMet])).toEqual([
      ['exercised', 3, 2, 0, 1],
      ['exercised', 0, 3, 1, 1],
      ['exercised', 4, 5, 1, 3],
      ['exercised', 1, 0, 0, 0],
      ['exercised', 4, 2, 0, 1],
      ['exercised', 2, 2, 0, 2],
      ['exercised', 0, 2, 0, 2],
      ['exercised', 0, 2, 1, 1],
      ['not observed', 0, 0, 0, 0],
      ['not observed', 0, 0, 0, 0]
    ]);
    expect(s[0].byType).toEqual({ late_assume: 2, late_response: 1 });
    expect(s[2].byType).toEqual({ stca_unresolved: 3, los: 1 });
    expect(Object.keys(s[0]).sort()).toEqual(['byType', 'findings', 'injects', 'injectsMet', 'injectsNotMet', 'name', 'status']);
    expect(s.reduce((n, c) => n + c.findings, 0)).toBe(F.length);
  });
  it('in words: findings and objectives, or the status', () => {
    const s = competencySummary(F, fixture);
    expect(summaryWords(s[0])).toEqual({ findings: '3 findings (late assume 2, late response 1)', objectives: '0 met, 1 not met, 1 not graded' });
    expect(summaryWords(s[3])).toEqual({ findings: '1 finding (clearance on a busy frequency 1)', objectives: 'none' });
    expect(summaryWords(s[8])).toEqual({ status: 'not observed by the simulator' });
  });
  it('a competency with no findings and no inject objectives in the session: not exercised in this session', () => {
    const r = copy(); r.injects = []; r.clearances = r.clearances.filter(c => c.result !== 'blocked');
    const s = competencySummary(findingsOf(r), r);
    expect(s.filter(c => c.status === 'not exercised').map(c => c.name)).toEqual(['Traffic & Capacity Management', 'Communication', 'Management of Non-routine Situations', 'Problem Solving & Decision Making', 'Workload Management']);
    expect(summaryWords(s[1])).toEqual({ status: 'not exercised in this session' });
    expect(s.filter(c => c.status === 'not observed').map(c => c.name)).toEqual(NOT_OBSERVED);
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

