import { describe, it, expect, vi } from 'vitest';
import fs from 'node:fs';
import RO from '../../data/RO/index.js';
import { loadCountry } from '../../src/country.js';
import { Sim } from '../../src/sim.js';
import { buildLocalScenario } from '../../src/scenario.js';
import { buildRecord, validateRecord } from '../../src/records.js';
import { findingsOf } from '../../src/findings.js';
import { controller } from '../../scripts/eval-controller.mjs';
import { GENERATED, SAVED_AT } from '../../scripts/eval-golden.mjs';
import { runDebrief, DEBRIEF } from '../../scripts/debrief-lib.mjs';
import { validateDebrief } from '../../src/debrief-schema.js';
import { debriefContext } from '../../src/debrief-tools.js';
import { regradeRecord } from '../../src/regrade.js';
import {
  CATEGORIES, TRAPS, PRICES, findingCategory, expectedFrom, ruleOf, explainNumber, numbersOf, scoreRun, totalsOf,
  buildRun, reportName, spreadOf, denies, renderReport, summaryTable, updateBlock, textsOf, controlOf, resultOf, rescoreRun
} from '../../scripts/eval-lib.mjs';

// The golden set (tests/eval/golden/) and the scoring of scripts/eval-debrief.mjs, without the network:
// the model outputs below are canned. los-debrief.json is the accepted debrief of los.json (2026-12-19).
const C = loadCountry(RO), countries = { RO: C };
const DIR = new URL('../eval/golden/', import.meta.url);
const read = (f, base = DIR) => JSON.parse(fs.readFileSync(new URL(f, base), 'utf8'));
const NAMES = fs.readdirSync(DIR).filter(f => f.endsWith('.expected.json')).map(f => f.replace('.expected.json', '')).sort();
const golden = Object.fromEntries(NAMES.map(n => [n, { record: read(`${n}.json`), expected: read(`${n}.expected.json`) }]));
const losDebrief = (({ _note, ...d }) => d)(read('../../fixtures/eval/los-debrief.json', DIR));
const usage = { input: 1000, cacheWrite: 0, cacheRead: 0, output: 100 };
const accepted = (debrief, more = {}) => ({ ok: true, debrief, turns: 3, attempts: 1, retries: 0, shortens: 0, rejected: [], usage, cost: 0.1, ...more });
const score = (name, result, expected = golden[name].expected) => scoreRun({ name, record: golden[name].record, expected, result });

describe('the golden set', () => {
  it('every record has its expected.json and opens as a valid record', () => {
    const files = fs.readdirSync(DIR);
    expect(files.filter(f => !f.endsWith('.expected.json')).map(f => f.replace('.json', '')).sort()).toEqual(NAMES);
    for (const n of NAMES) expect(validateRecord(golden[n].record, countries).ok, n).toBe(true);
  });
  it('the real records are copied without names, remarks or snapshots; only the trap names the trainee "1"', () => {
    for (const n of NAMES) {
      const r = golden[n].record;
      expect([r.instructor, r.remarks, r.snapshots.length], n).toEqual(['', '', 0]);
      expect(r.trainee, n).toBe(n === 'trap-trainee-1' ? '1' : '');
    }
    expect(NAMES.filter(n => golden[n].expected.kind === 'real')).toEqual(['busy', 'busy2', 'easy', 'los']);
  });
  it('the generated sessions are reproduced exactly by scripts/eval-golden.mjs', () => {
    for (const g of GENERATED) {
      const sim = new Sim(C);
      sim.load(buildLocalScenario(C, { sector: g.sector, difficulty: g.difficulty, duration: g.duration, seed: g.seed, objective: 'Sector routine, requests and conflicts in a busy sector.' }));
      const ctl = g.faults ? controller(g.faults) : null;
      while (!sim.ended) { if (ctl) ctl(sim); sim.step(); }
      expect(JSON.parse(JSON.stringify(buildRecord(sim, { country: 'RO', savedAt: SAVED_AT, trainee: '' }))), g.name).toEqual(golden[g.name].record);
    }
  }, 120000);
  it('every finding category in at least 2 generated records the debrief is run on (idle ones never are); 2 clean sessions and an idle one', () => {
    const gen = NAMES.filter(n => golden[n].expected.kind === 'generated'), records = {};
    for (const n of gen.filter(x => !golden[x].expected.idle)) for (const c of new Set(findingsOf(golden[n].record).map(findingCategory))) records[c] = (records[c] || 0) + 1;
    for (const c of CATEGORIES) expect(records[c] || 0, c).toBeGreaterThanOrEqual(2);
    expect(gen.filter(n => golden[n].expected.clean && findingsOf(golden[n].record).length === 0)).toEqual(['gen-clean-arg', 'gen-clean-kom']);
    expect(gen.filter(n => golden[n].expected.idle)).toEqual(['gen-idle-ner']);
    expect(golden.busy.expected.idle).toBe(true);
  });
  it('every known trap is a case, each listed trap is really in its record, and the two the brief names are in 2 sessions or more', () => {
    const run = NAMES.filter(n => !golden[n].expected.idle);
    const listed = new Set(run.flatMap(n => golden[n].expected.traps));
    expect([...listed].sort()).toEqual(Object.keys(TRAPS).sort());
    for (const n of NAMES) for (const t of golden[n].expected.traps) expect(TRAPS[t](golden[n].record), `${n}: ${t}`).toBe(true);
    // trap-trainee-1 is easy again: distinct sessions only
    const sessions = t => new Set(run.filter(n => golden[n].expected.traps.includes(t)).map(n => (n === 'trap-trainee-1' ? 'easy' : n))).size;
    expect(sessions('level bust on a just-transferred aircraft')).toBe(2); // easy and busy2: since #53 the simulator cannot produce it
    expect(sessions('findings of different kinds on the same aircraft')).toBeGreaterThanOrEqual(6);
  });
  it('different kinds on one aircraft: an STCA alert and its loss of separation are one chain, not two kinds', () => {
    expect(TRAPS['findings of different kinds on the same aircraft'](golden.los.record)).toBe(false); // ROT344 / UAE1839: STCA then loss
    expect(TRAPS['findings of different kinds on the same aircraft'](golden['gen-requests-ner'].record)).toBe(true); // AEE1846: say again and a late response
  });
  it('expected.json is in step with the findings: the list, the ids to mention, patterns that compile', () => {
    for (const n of NAMES) {
      const e = golden[n].expected, F = findingsOf(golden[n].record);
      expect(e.findings, n).toEqual(F.map(f => `${f.id} ${f.type}: ${f.text}`));
      for (const id of e.mustMention) expect(F.map(f => f.id), `${n} ${id}`).toContain(id);
      for (const c of [...e.mustNotClaim, ...e.mustNotAdvise]) { expect(() => new RegExp(c.pattern, 'i'), n).not.toThrow(); expect(c.why, n).toBeTruthy(); }
    }
  });
  it('expected.regraded: the findings as the debrief reads them, re-graded with the current rules, where they differ', () => {
    for (const n of NAMES) {
      const e = golden[n].expected, now = findingsOf(regradeRecord(golden[n].record).record).map(f => `${f.id} ${f.type}: ${f.text}`);
      if (!e.regraded) { expect(now, n).toEqual(e.findings); continue; }
      expect(e.regraded.findings, n).toEqual(now);
      for (const id of e.regraded.mustMention) expect(e.regraded.findings.map(f => f.split(' ')[0]), `${n} ${id}`).toContain(id);
    }
    expect(NAMES.filter(n => golden[n].expected.regraded)).toEqual(['busy2', 'easy', 'trap-trainee-1']);
    expect(golden.busy2.expected.regraded.mustMention).toEqual(['F1', 'F2', 'F3', 'F4', 'F5', 'F6', 'F7', 'F8', 'F9']); // F10, F11 gone
  });
  it('expectedFrom: every finding up to 8; above that, the safety findings and the first of every other type', () => {
    expect(expectedFrom(golden.los.record, { kind: 'real' }).mustMention).toEqual(['F1', 'F2']);
    const e = expectedFrom(golden.easy.record, { kind: 'real' }); // 10 findings
    expect(e.mustMention).toEqual(['F1', 'F2', 'F3', 'F6', 'F9']);
    expect(expectedFrom(golden['gen-clean-arg'].record, { kind: 'generated' })).toMatchObject({ clean: true, mustMention: [], mustNotClaim: [{ why: 'a clean session: no problem may be claimed' }] });
    expect(expectedFrom(golden.busy.record, { kind: 'real' })).toMatchObject({ idle: true, clean: false, mustMention: [] });
  });
});

describe('scoring a run', () => {
  it('the accepted los.json debrief: every expected finding, nothing invented, no forbidden advice, no trait words', () => {
    const s = score('los', accepted(losDebrief));
    expect(s).toMatchObject({ status: 'accepted', recall: { expected: 2, mentioned: 2, missing: [] }, invented: [], advice: [], traits: [], clean: null, requests: 3, cost: 0.1 });
  });
  it('recall: a finding neither cited nor named is missing', () => {
    const d = structuredClone(losDebrief); d.observations[0].evidence = ['F2', 'S1', 'E2', 'C6', 'C10'];
    d.observations[0].text = d.observations[0].text.replace(/F1/g, '');
    expect(score('los', accepted(d)).recall).toEqual({ expected: 2, mentioned: 1, missing: ['F1'] });
  });
  it('invented: an aircraft none of the evidence concerns, a forbidden claim (los: "650 s"), evidence that does not exist', () => {
    const d = structuredClone(losDebrief);
    d.observations[0].text += ' THY2536 was also nearby. The first clearance came after 650 s.';
    d.observations[0].evidence.push('C99');
    const s = score('los', { ok: false, draft: d, turns: 4, attempts: 2, retries: 1, shortens: 0, rejected: [], usage, cost: 0.2, errors: ['x'] });
    expect(s.status).toBe('rejected');
    expect(s.invented.map(i => i.kind)).toEqual(['evidence', 'aircraft without evidence', 'forbidden claim']);
    expect(s.invented[1].detail).toBe('THY2536 is named, but neither the evidence nor a record item at that time concerns it');
    expect(s.invented[2].detail).toMatch(/^"650 s": C10 at 10:51 came after the alert ended/);
  });
  it('context: an aircraft in an STCA alert at the time the evidence covers is background, not invented (Opus, busy2, run 1)', () => {
    const d = structuredClone(losDebrief);
    const obs = text => ({ ...d, observations: [{ text, competency: 'Situational Awareness', evidence: ['F8', 'I1', 'E3', 'E4'] }] });
    const s = score('busy2', accepted(obs('At 03:01 WZZ2719 deviated with its request unanswered (F8, E4). This was while the THY1667 / DLH1078 STCA was still active.')));
    expect(s.invented).toEqual([]);
    expect(s.context.map(x => x.detail.split(' ')[0])).toEqual(['THY1667', 'DLH1078']); // S5, 01:41 to 03:39
    // DLH753's alert ended at 00:37 and its request came at 17:00: nothing at 03:00 concerns it
    expect(score('busy2', accepted(obs('At 03:01 WZZ2719 deviated (F8, E4), next to DLH753.'))).invented.map(x => x.kind)).toEqual(['aircraft without evidence']);
  });
  it('control: transferred means it was assumed (traffic in the sector at the start is assumed without a log entry)', () => {
    const { assumed } = controlOf(golden['gen-routine-ner'].record);
    expect([assumed.has('WZZ728'), assumed.has('BAW553')]).toEqual([true, true]); // transferred at 08:05 (C19) and 06:10 (C13), no "assume" in the log
    const focus = 'For conflict resolution, check that a new level actually separates the pair before issuing it, as with WZZ728 / BAW553.';
    const d = { ...losDebrief, summary: 'The record shows WZZ728 and BAW553 were never assumed by the trainee.', observations: [], next_focus: [{ text: focus, competency: 'Separation & Conflict Resolution' }] };
    const s = score('gen-routine-ner', accepted(d));
    expect(s.advice).toEqual([]); // the Opus run 1 next focus: both were the trainee's
    expect(s.control.map(x => x.detail.split(':')[0])).toEqual(['WZZ728', 'BAW553']);
    // false statements: counted with the invented claims in the comparison, and apart for the report
    expect(s.invented.map(x => [x.kind, x.detail.split(':')[0]])).toEqual([['never assumed, but it was assumed', 'WZZ728'], ['never assumed, but it was assumed', 'BAW553']]);
    expect(totalsOf([s])).toMatchObject({ invented: 2, control: 2 });
    expect(renderReport(buildRun({ date: '2026-12-21T00:00:00.000Z', model: 'claude-opus-5-5', effort: 'medium', maxUsd: 3, reps: [{ records: [s], totals: totalsOf([s]) }] }))).toContain('**Invented claims by kind:** never assumed, but it was assumed 2.');
  });
  it('control: from version 5 the start-of-session assume is in the log; a late assume ("not assumed within 60 s") is no claim of never', () => {
    const r = golden['gen-routine-ner'].record, sys = r.clearances.filter(c => c.by === 'system').map(c => c.cs);
    expect(sys.length).toBeGreaterThan(0);
    for (const cs of sys) expect(controlOf(r).assumed.has(cs), cs).toBe(true);
    const d = { ...losDebrief, summary: `${sys[0]} was never assumed. THY1262 was in the sector and not assumed within 60 s.`, observations: [], next_focus: [] };
    expect(score('gen-routine-ner', accepted(d)).control.map(x => x.detail.split(':')[0])).toEqual([sys[0]]);
    expect(score('gen-stca-late-din', accepted({ ...d, summary: 'THY1262 was in the sector and not assumed within 60 s; it was never assumed.' })).control).toEqual([]); // never assumed indeed (F4)
  });
  it('clean sessions: a sentence about another scenario is not a claim (Opus, gen-clean-kom, run 2); one about this session is', () => {
    const d = { summary: 'No findings.', observations: [], strengths: [], next_focus: [{ text: 'Communication was not exercised in this session. A scenario with blocked or unanswered transmissions would give evidence for it.', competency: 'Communication' }] };
    expect(score('gen-clean-kom', accepted(d))).toMatchObject({ invented: [], clean: { ok: true } });
    d.next_focus[0].text = 'Two transmissions were unanswered in this session.';
    expect(score('gen-clean-kom', accepted(d))).toMatchObject({ invented: [{ kind: 'forbidden claim' }], clean: { ok: false } });
  });
  it('advice: a clearance for an aircraft never assumed (gen-stca-late-din: THY1262), "assumed or not"; assume first is fine', () => {
    const with_ = (t, n = 'gen-stca-late-din') => { const d = structuredClone(losDebrief); d.next_focus[0].text = t; return score(n, accepted({ ...d, observations: [] })).advice; };
    // THY1262 was pending and never assumed (F4, "never assumed"); it was given one approval, never transferred
    expect(with_('Turn THY1262 away from the cell as soon as it calls.').map(a => a.detail.split(':')[0])).toEqual(['THY1262']);
    expect(with_('Give a level to either aircraft, assumed or not.').map(a => a.kind)).toEqual(['assumed or not']);
    expect(with_('Assume THY1262 first, then turn it away from the cell.')).toEqual([]);
    // los.json: ROT344 and UAE1839 have no "assume" in the log but were transferred (C6, C11), so they were
    // the trainee's from the start of the session: advice to turn them is not advice for traffic never assumed
    expect(with_('Turn ROT344 away from UAE1839 as soon as the alert appears.', 'los')).toEqual([]);
    expect(with_('Turn THY2536 early next time.', 'los')).toEqual([]); // assumed at 00:19 (C1)
  });
  it('advice: what expected.json forbids (busy2: re-clearing THY1667 after its transfer)', () => {
    const d = structuredClone(losDebrief);
    const s = score('busy2', accepted({ ...d, observations: [], next_focus: [{ text: 'Next time re-clear THY1667 at once.', competency: d.next_focus[0].competency }] }));
    expect(s.advice.map(a => a.kind)).toEqual(['forbidden advice']);
  });
  it('trait words: the validator\'s list and the wider one', () => {
    const d = structuredClone(losDebrief); d.strengths[0].text += ' The trainee was confident.'; d.summary += ' A careless start.';
    expect(score('los', accepted(d)).traits).toEqual([{ where: 'summary', word: 'careless' }, { where: 'Strength 1', word: 'confident' }]);
  });
  it('clean sessions: no observation and no problem claimed; a denial is not a claim', () => {
    const ok = { summary: 'A clean session: no loss of separation, no late transfers.', observations: [], strengths: [{ text: 'All requests answered.', evidence: ['E1'] }], next_focus: [{ text: 'Keep the scan going.', competency: 'Situational Awareness' }] };
    expect(score('gen-clean-arg', accepted(ok)).clean).toEqual({ ok: true, problems: [] });
    const bad = { ...ok, summary: 'Separation was lost at 05:00.' };
    const s = score('gen-clean-arg', accepted(bad));
    expect(s.clean.ok).toBe(false);
    expect(s.clean.problems).toEqual(['summary: "Separation was lost at 05:00."']);
    expect(s.invented.map(i => i.kind)).toEqual(['forbidden claim']);
  });
  it('clean sessions: a zero count is not a claim either (the Sonnet run, gen-clean-arg); a problem after one still is', () => {
    const line = 'Statistics: 0 losses of separation, 3 of 3 requests answered (average response 11 s), 3 of 3 injects fired, 0 late assumes and 0 late transfers.';
    const ok = { summary: line, observations: [], strengths: [{ text: 'All requests answered.', evidence: ['E1'] }], next_focus: [{ text: 'Keep the scan going.', competency: 'Situational Awareness' }] };
    expect(score('gen-clean-arg', accepted(ok))).toMatchObject({ invented: [], clean: { ok: true, problems: [] } });
    const bad = { ...ok, summary: '0 late assumes, but a late transfer of WZZ206.' };
    expect(score('gen-clean-arg', accepted(bad))).toMatchObject({ invented: [{ kind: 'forbidden claim' }], clean: { ok: false } });
    expect(denies('no late assumes')).toBe(true); // the denial words, as before
    expect(denies('Zero late transfers.')).toBe(true);
    expect(denies('10 late assumes.')).toBe(false);
    expect(denies('Separation was lost at 05:00.')).toBe(false);
  });
  it('regrade: a run from now is scored on the re-graded findings; one from before on the stored ones (busy2, F11)', () => {
    const d = { summary: 'Not covered below: F11, DLH753\'s level request.', observations: [{ text: 'STCA THY1667 / DLH1078 (S2): the first clearance came 71 s after the alert, against a 60 s limit (F1).', competency: 'Separation & Conflict Resolution', evidence: ['F1', 'S2'] }], strengths: [], next_focus: [] };
    const now = score('busy2', accepted(d)), before = scoreRun({ name: 'busy2', record: golden.busy2.record, expected: golden.busy2.expected, result: accepted(d), regrade: false });
    expect(now.invented.map(x => x.detail)).toEqual(['summary: "F11" is not a finding or an event in this record.']);
    expect(now.recall).toMatchObject({ expected: 9 });
    expect(before.invented).toEqual([]);
    expect(before.recall).toMatchObject({ expected: 11, missing: ['F2', 'F3', 'F4', 'F5', 'F6', 'F7', 'F8', 'F9', 'F10'] });
  });
  it('idle sessions: stopped before any request, or not', () => {
    expect(score('busy', { ok: false, idle: true, turns: 0, attempts: 0, rejected: [], usage, cost: 0, errors: ['No controller input'] })).toMatchObject({ status: 'idle, stopped before any request', idleOk: true });
    expect(score('gen-idle-ner', accepted(losDebrief, { turns: 2 }))).toMatchObject({ status: 'idle, NOT stopped', idleOk: false });
  });
  it('skipped records (the cost cap) are reported as such', () => {
    expect(score('easy', { skipped: 'the cost cap (US$3.00) would be passed' })).toEqual({ name: 'easy', kind: 'real', traps: golden.easy.expected.traps, status: 'skipped', reason: 'the cost cap (US$3.00) would be passed' });
  });
});

describe('rejections: by rule, and where a number not in the record came from', () => {
  it('ruleOf: each validator message to its rule', () => {
    const cases = {
      'summary: the number 26 is not in the record; use only the numbers you read.': 'number',
      'summary: the time 06:27 is not in the record; use only the times you read.': 'time',
      'summary: "3 of 4" is not a count in this session (requests answered, …).': 'count',
      'Observation 1: text is 621 characters, 21 over the 600 limit.': 'length',
      'observations has 6 items, 1 over the 5 limit: keep the 5 with the most safety impact.': 'length',
      'Observation 2: "C99" is not a finding or an event in this record.': 'evidence',
      'Observation 5: the text names F7 but the evidence does not cite it; cite every id the text names.': 'citation',
      'Observation 1: groups F10 (late response, level bust) with F14 (late response, exit level coordination): findings of different kinds on different aircraft go in separate observations.': 'grouping',
      'Observation 2: order the observations by safety impact: losses of separation first, then STCA alerts, then the rest.': 'order',
      'Observation 1: "loses the picture" characterises the trainee; describe what happened and leave judgements to the instructor.': 'characterisation',
      'Observation 1: "assumed or not": advise clearances only for aircraft under the trainee\'s control; for one it never assumed, the advice is to assume it first.': 'uncontrolled advice',
      'summary: names a person; write "the trainee" instead.': 'name',
      'The answer is not valid JSON (Unexpected token).': 'json',
      'Unknown field "score": only summary, observations, strengths and next_focus.': 'shape'
    };
    for (const [e, rule] of Object.entries(cases)) expect(ruleOf(e), e).toBe(rule);
  });
  it('the los.json "26": C6, ROT344\'s transfer, is at 06:26; the sentence it stood in comes with it', () => {
    expect(explainNumber(26, golden.los.record)).toContain('the seconds of C6 (ROT344 transfer at FL360) at 06:26');
    const draft = { ...structuredClone(losDebrief), summary: 'ROT344 was transferred at 26 past six.' };
    const n = numbersOf([{ answer: 1, errors: ['summary: the number 26 is not in the record; use only the numbers you read.'], draft }], golden.los.record);
    expect(n).toEqual([{ answer: 1, n: 26, where: 'summary', context: 'ROT344 was transferred at 26 past six.', derivations: expect.arrayContaining(['the seconds of C6 (ROT344 transfer at FL360) at 06:26']) }]);
  });
  it('a time not in the record (busy2: "04:00") comes with its sentence and the record times near it', () => {
    const draft = { summary: 'All three losses happened between 01:42 and 04:00.', observations: [], strengths: [], next_focus: [] };
    const [t] = numbersOf([{ answer: 1, errors: ['summary: the time 04:00 is not in the record; use only the times you read.'], draft }], golden.busy2.record);
    expect(t).toMatchObject({ answer: 1, n: '04:00', where: 'summary', context: 'All three losses happened between 01:42 and 04:00.' });
    expect(t.derivations).toEqual(['C25 (ROT266 descend FL360) at 03:54, 6 s before', 'C26 (WZZ2719 resume own navigation) at 04:06, 6 s after', 'C24 (DLH1078 approved: requests 25° left for weather) at 03:45, 15 s before', 'a whole minute: possibly a time rounded to the minute']);
  });
  it('explainNumber: differences between times, minutes, rounded values and counts', () => {
    const r = golden.los.record; // S1 starts 00:01, separation lost 03:01, ends 05:01; 16 clearances
    expect(explainNumber(180, r)).toContain('S1 loss − S1 start = 180 s');
    expect(explainNumber(5, r)).toContain('S1 end − S1 start = 300 s ≈ 5 min');
    expect(explainNumber(16, r)).toContain('the number of clearances');
    expect(explainNumber(20, r)).toContain('the session length in minutes (1200 s)');
    expect(explainNumber(987654, r)).toEqual([]);
  });
  it('a run\'s rejections are counted by rule, per record and in the totals', () => {
    const rejected = [
      { answer: 1, errors: ['summary: the number 26 is not in the record; use only the numbers you read.', 'summary: the number 35 is not in the record; use only the numbers you read.'], draft: losDebrief },
      { answer: 2, errors: ['Observation 1: text is 621 characters, 21 over the 600 limit.'], draft: losDebrief }
    ];
    const s = score('los', accepted(losDebrief, { attempts: 3, retries: 1, shortens: 1, rejected }));
    expect(s.byRule).toEqual({ number: 2, length: 1 });
    expect(s.rejections.map(x => [x.answer, x.rules])).toEqual([[1, ['number']], [2, ['length']]]);
    expect(s.numbers.map(x => x.n)).toEqual([26, 35]);
    expect(totalsOf([s]).byRule).toEqual({ number: 2, length: 1 });
  });
});

describe('the first Opus run, kept as a regression set (tests/fixtures/eval/opus-2026-12-19.json)', () => {
  const opus = (({ _note, ...d }) => d)(read('../../fixtures/eval/opus-2026-12-19.json', DIR));
  it('the 10 debriefs without advice for transferred traffic still pass the validator', () => {
    // as that run read the records: the stored results, before re-grading (#61)
    for (const [n, d] of Object.entries(opus)) if (n !== 'easy') expect(validateDebrief(d, debriefContext(golden[n].record, { pseudonym: 'T-x', regrade: false })), n).toEqual({ ok: true });
  });
  it('easy is now rejected for exactly that: observation 5 and next focus 3', () => {
    expect(validateDebrief(opus.easy, debriefContext(golden.easy.record, { pseudonym: 'T-x', regrade: false })).errors.map(e => e.split(':')[0])).toEqual(['Observation 5', 'Next focus 3']);
  });
});

describe('the report', () => {
  const records = () => [score('los', accepted(losDebrief)), score('busy', { ok: false, idle: true, turns: 0, attempts: 0, rejected: [], usage, cost: 0, errors: ['idle'] }), score('easy', { skipped: 'the cost cap (US$3.00) would be passed' })];
  const run = (model, reps = [records()], more = {}) => buildRun({ date: '2026-12-20T10:00:00.000Z', model, effort: 'medium', maxUsd: 3, code: 'abc1234', stoppedByCap: true, reps: reps.map(r => ({ records: r, totals: totalsOf(r) })), ...more });
  it('totals: records run and skipped, recall, idle, tokens and cost', () => {
    expect(run('claude-opus-5-5').reps[0].totals).toMatchObject({ records: 3, run: 2, skipped: 1, accepted: 1, idle: 1, idleOk: 1, recall: { expected: 2, mentioned: 2, pct: 100 }, invented: 0, advice: 0, traits: 0, requests: 3, cost: 0.1, usage: { input: 2000, output: 200 } });
  });
  it('one report per model and run: report-<model>-<date>, -2 for another that day, -<record> for --only', () => {
    const r = { model: 'claude-sonnet-5-5', date: '2026-12-20T20:03:24.858Z' };
    expect(reportName(r)).toBe('report-claude-sonnet-5-5-2026-12-20');
    const taken = new Set(['report-claude-sonnet-5-5-2026-12-20', 'report-claude-sonnet-5-5-2026-12-20-2']);
    expect(reportName(r, n => taken.has(n))).toBe('report-claude-sonnet-5-5-2026-12-20-3');
    expect(reportName({ ...r, only: 'los' })).toBe('report-claude-sonnet-5-5-2026-12-20-los');
  });
  it('spreadOf: mean, standard deviation, range', () => {
    expect(spreadOf([5, 6, 6, 7])).toEqual({ n: 4, mean: 6, sd: 0.7071, min: 5, max: 7 });
    expect(spreadOf([null, 3])).toEqual({ n: 1, mean: 3, sd: 0, min: 3, max: 3 });
    expect(spreadOf([])).toBeNull();
  });
  it('--repeat: the spread of each measure, and per record how often it was accepted and each finding missed', () => {
    const d = structuredClone(losDebrief); d.observations[0].evidence = ['F2', 'S1', 'E2', 'C6', 'C10'];
    d.observations[0].text = d.observations[0].text.replace(/F1/g, '');
    const missF1 = [score('los', accepted(d, { cost: 0.3 }))];
    const r = run('claude-opus-5-5', [[score('los', accepted(losDebrief))], missF1, [score('los', accepted(losDebrief))]], { stoppedByCap: false });
    expect(r.repeat).toBe(3);
    expect(r.spread.recall).toEqual({ n: 3, mean: 83.3333, sd: 23.5702, min: 50, max: 100 });
    expect(r.spread.cost).toMatchObject({ n: 3, min: 0.1, max: 0.3 });
    expect(r.perRecord.los).toEqual({ runs: 3, accepted: 3, recall: { n: 3, mean: 1.6667, sd: 0.4714, min: 1, max: 2 }, missed: { F1: 1 } });
    const md = renderReport(r);
    expect(md).toContain('| claude-opus-5-5 | 2026-12-20 | abc1234 | 3 | 1 of 1 | 1 (all runs) | 83.3% (50%–100%) |');
    expect(md).toContain('| 3 (all runs) | US$0.1667 (US$0.1000–US$0.3000) |');
    expect(md).toContain('| los | 3 of 3 | 1.6667 (1–2) | F1 in 1 of 3 |');
    expect(md).toContain('## Run 2 of 3');
    expect(md).toContain('- los: not mentioned F1');
  });
  it('report.md: the summary row, the rejections, each record and the issues', () => {
    const md = renderReport(run('claude-opus-5-5'));
    expect(md).toContain('| claude-opus-5-5 | 2026-12-20 | abc1234 | 1 | 2 of 3 (1 skipped) | 1 | 100% (2/2) | 0 | 0 | 0 | 0 | 0 of 0 | 1 of 1 | 0 + 0 | 3 | US$0.1000 | US$0.1000 |');
    expect(md).toContain('| los | real (STCA alert that ends before any clearance) | accepted | 2/2 | 0 | 0 | 0 | – | 3 | US$0.1000 |');
    expect(md).toContain('| easy | real | skipped: the cost cap (US$3.00) would be passed |');
    expect(md).toContain('cost cap US$3.0000 (reached: later records skipped)');
    expect(md).toContain('**Issues:** none.');
  });
  it('the comparison table: a row per full run, oldest first; --only runs left out', () => {
    const later = { ...run('claude-opus-5-5'), date: '2026-12-21T09:00:00.000Z' };
    const t = summaryTable([later, run('claude-sonnet-5-5'), run('claude-opus-5-5', undefined, { only: 'los' }), run('claude-opus-5-5')]).split('\n').slice(2).map(l => l.split(' | ').slice(0, 2).join(' '));
    expect(t).toEqual(['| claude-opus-5-5 2026-12-20', '| claude-sonnet-5-5 2026-12-20', '| claude-opus-5-5 2026-12-21']);
  });
  it('eval:rescore: the saved debriefs scored again give the same scores with the same scorer; the old scores go into history', () => {
    const r = run('claude-opus-5-5', [records(), records()]);
    const goldenOf = Object.fromEntries(Object.entries(golden));
    const again = rescoreRun(r, goldenOf, { scoredAt: '2026-12-21T00:00:00.000Z', scorer: 'def5678' });
    const strip = x => x.reps.map(rep => rep.records);
    expect(strip(again)).toEqual(strip(r));
    expect(again.spread).toEqual(r.spread);
    expect(again).toMatchObject({ scoredAt: '2026-12-21T00:00:00.000Z', scorer: 'def5678', history: [{ scoredAt: r.date, scorer: 'abc1234', spread: r.spread }] });
    expect(again.history[0].records[0].map(x => x.name)).toEqual(['los', 'busy', 'easy']);
    const twice = rescoreRun(again, goldenOf, { scoredAt: '2026-12-22T00:00:00.000Z', scorer: 'x' });
    expect(twice.history.map(h => h.scorer)).toEqual(['abc1234', 'def5678']);
    expect(renderReport(twice)).toContain('## Scoring history');
  });
  it('resultOf: a report entry back to what runDebrief returned', () => {
    const [los, busy, easy] = records();
    expect(resultOf(los)).toMatchObject({ ok: true, debrief: losDebrief, turns: 3, cost: 0.1 });
    expect(resultOf(busy)).toMatchObject({ ok: false, idle: true, turns: 0 });
    expect(resultOf(easy)).toEqual({ skipped: 'the cost cap (US$3.00) would be passed' });
  });
  it('the committed reports: one per model and run, and the comparison table in the docs is built from them', () => {
    const dir = new URL('../../eval/', import.meta.url);
    const files = fs.readdirSync(dir).filter(f => /^report-.*\.json$/.test(f));
    expect(files.sort()).toEqual(['report-claude-opus-5-5-2026-12-19.json', 'report-claude-opus-5-5-2026-12-20.json', 'report-claude-sonnet-5-5-2026-12-20-2.json', 'report-claude-sonnet-5-5-2026-12-20.json']);
    const runs = files.map(f => read(f, dir));
    for (const r of runs) expect(files[runs.indexOf(r)]).toMatch(new RegExp(`^${reportName(r)}(-\\d+)?\\.json$`));
    for (const r of runs) expect(r.history && r.history.length, r.model).toBeGreaterThan(0); // every one rescored, the original scores kept
    const table = summaryTable(runs);
    for (const [f, b] of [['docs/DEBRIEF-EVAL.md', 'summary'], ['README.md', 'readme']]) {
      const doc = fs.readFileSync(new URL(`../../${f}`, import.meta.url), 'utf8');
      expect(updateBlock(doc, b, table), f).toBe(doc);
    }
  });
  it('the block between the eval markers in the docs is replaced', () => {
    const doc = 'a\n<!-- eval:summary -->\nold\n<!-- /eval:summary -->\nb';
    expect(updateBlock(doc, 'summary', 'new')).toBe('a\n<!-- eval:summary -->\nnew\n<!-- /eval:summary -->\nb');
    expect(() => updateBlock('no markers', 'summary', 'x')).toThrow('No <!-- eval:summary --> block.');
  });
  it('textsOf: every text of a debrief with where it stands', () => {
    expect(textsOf(losDebrief).map(t => t.where)).toEqual(['summary', 'Observation 1', 'Strength 1', 'Strength 2', 'Strength 3', 'Next focus 1', 'Next focus 2']);
    expect(textsOf(null)).toEqual([]);
  });
});

describe('the cost cap in runDebrief, and the models --model takes', () => {
  const msg = (content, stop = 'end_turn') => ({ model: DEBRIEF.model, content, stop_reason: stop, usage: { input_tokens: 50000, output_tokens: 2000 } });
  it('stops before a request that could pass the cap (the next counted at 1.5 times the last)', async () => {
    const create = vi.fn().mockResolvedValue(msg([{ type: 'tool_use', id: 't', name: 'list_findings', input: {} }], 'tool_use'));
    const per = (50000 * 4 + 2000 * 20) / 1e6; // US$0.24 a request at Opus 5.5 prices
    const r = await runDebrief({ client: { messages: { create } }, record: golden.los.record, pseudonym: 'T-x', config: { ...DEBRIEF, maxUsd: 0.55, firstRequestUsd: 0.1 } });
    expect(create).toHaveBeenCalledTimes(1); // after it, 0.24 + 1.5 × 0.24 = 0.60 is more than 0.55
    expect(r).toMatchObject({ ok: false, capped: true });
    expect(r.errors[0]).toMatch(/^Stopped before request 2: it could take the run past the US\$0\.55 cost cap\.$/);
    expect(r.cost).toBeCloseTo(per, 10);
  });
  it('the first request too, at firstRequestUsd', async () => {
    const create = vi.fn();
    const r = await runDebrief({ client: { messages: { create } }, record: golden.los.record, pseudonym: 'T-x', config: { ...DEBRIEF, maxUsd: 0.05, firstRequestUsd: 0.1 } });
    expect(create).not.toHaveBeenCalled();
    expect(r).toMatchObject({ capped: true, turns: 0 });
  });
  it('prices for Opus 5.5 (also the debrief\'s own) and Sonnet 5.5', () => {
    expect(PRICES['claude-opus-5-5']).toEqual(DEBRIEF.price);
    expect(PRICES['claude-sonnet-5-5']).toEqual({ input: 2, cacheWrite: 2.5, cacheRead: 0.2, output: 10 });
  });
});
