import { describe, it, expect, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { findingsOf } from '../../src/findings.js';
import { fmtT } from '../../src/geo.js';
import RO from '../../data/RO/index.js';
import { loadCountry } from '../../src/country.js';
import { Sim } from '../../src/sim.js';
import { buildLocalScenario } from '../../src/scenario.js';
import { buildRecord, validateRecord, SCHEMA_VERSION } from '../../src/records.js';
import { DEBRIEF_SCHEMA, validateDebrief, parseDebrief, numberErrors, OBSERVED_COMPETENCIES, DEBRIEF_LIMITS } from '../../src/debrief-schema.js';
import { DEBRIEF_TOOLS, debriefContext, freeText, replaceableName } from '../../src/debrief-tools.js';
import { spawnSync } from 'node:child_process';
import { runDebrief, pseudonymOf, debriefSalt, runSummary, costOf, outputPaths, rejectedReport, idleReason, DEBRIEF, SALT_FILE, SYSTEM } from '../../scripts/debrief-lib.mjs';

// The AI debrief without the network: the validator, the tools over the record, and the agent loop
// against a mocked client (client.messages.create returns scripted responses).
// Counts in the fixture's overview: requests 2 of 3, injects 6 of 6, objectives 1 of 5 met (4 not met),
// per competency e.g. Separation & Conflict Resolution 1 met and 3 not met of 4; findings 3 of 14 STCA,
// 2 of 14 late assume, 1 of 14 say again.
// tests/fixtures/findings-record.json: trainee "Ana Pop", instructor "I. Ionescu", 14 findings F1-F14
// (see tests/unit/findings.test.js), F1 STCA ROT344 / UAE1839 (Separation & Conflict Resolution),
// F2 late assume THY2799 (Situational Awareness), F3 say again (Communication).
const fixture = JSON.parse(fs.readFileSync(new URL('../fixtures/findings-record.json', import.meta.url), 'utf8'));
const C = loadCountry(RO), countries = { RO: C };
const read = f => fs.readFileSync(new URL(`../../${f}`, import.meta.url), 'utf8');
const record = () => ({ ...structuredClone(fixture), remarks: 'Ana Pop rushed the level bust; talk about it. — I. Ionescu', scenario: { ...structuredClone(fixture.scenario), title: 'Suggested for ANA POP: ARGES', objective: 'Help Ana Pop keep the picture during a level bust.' } });
const ctx = debriefContext(record(), { pseudonym: 'T-test' });
const good = () => ({
  summary: 'A busy session: separation was lost once after a late first clearance, and two flights were assumed late.',
  observations: [
    { text: 'The first clearance to the conflicting pair came 40 s after the STCA alert, and separation was still lost at 03:01.', competency: 'Separation & Conflict Resolution', evidence: ['F1', 'S1', 'C4', 'E4'] },
    { text: 'THY2799 was assumed 70 s after it was transferred, past the 60 s limit.', competency: 'Situational Awareness', evidence: ['F2', 'E1', 'C1'] }
  ],
  strengths: [{ text: 'The level request was answered after 30 s.', evidence: ['I4', 'E15'] }],
  next_focus: [{ text: 'Scan for STCA predictions and act on them first.', competency: 'Separation & Conflict Resolution' }]
});
const errorsOf = d => validateDebrief(d, ctx).errors || [];

describe('debrief schema', () => {
  it('a JSON schema for structured outputs: every object closed, every field required', () => {
    const objects = [DEBRIEF_SCHEMA, ...['observations', 'strengths', 'next_focus'].map(k => DEBRIEF_SCHEMA.properties[k].items)];
    for (const o of objects) {
      expect(o.additionalProperties).toBe(false);
      expect(o.required.sort()).toEqual(Object.keys(o.properties).sort());
    }
    expect(DEBRIEF_SCHEMA.properties.observations.items.properties.competency.enum).toEqual(OBSERVED_COMPETENCIES);
    expect(OBSERVED_COMPETENCIES).not.toContain('Teamwork');
    expect(OBSERVED_COMPETENCIES).toHaveLength(8);
  });
});

describe('validateDebrief', () => {
  it('passes an answer whose every observation explains findings with ids from the record', () => {
    expect(validateDebrief(good(), ctx)).toEqual({ ok: true });
  });
  it('rejects ids that are not in the record', () => {
    const d = good(); d.observations[0].evidence = ['F1', 'F99', 'E404']; d.strengths[0].evidence = ['C77'];
    expect(errorsOf(d)).toEqual([
      'Observation 1: "F99" is not a finding or an event in this record.',
      'Observation 1: "E404" is not a finding or an event in this record.',
      'Strength 1: "C77" is not a finding or an event in this record.'
    ]);
  });
  it('rejects an observation that cites no finding: it would be a new finding', () => {
    const d = good(); d.observations[1].evidence = ['E1', 'C1'];
    expect(errorsOf(d)).toEqual(['Observation 2: it must cite at least one finding (F...): observations explain findings, they do not add new ones.']);
  });
  it('rejects an observation with no evidence, or a competency that is not one of its findings\'', () => {
    const d = good(); d.observations[0].evidence = []; d.observations[1].competency = 'Coordination';
    expect(errorsOf(d)).toEqual([
      'Observation 1: evidence must list at least one id.',
      'Observation 2: competency "Coordination" is not the competency of any finding it cites (Situational Awareness).'
    ]);
  });
  it('rejects a competency the simulator does not observe, or one not in the framework', () => {
    const d = good(); d.observations[0].competency = 'Teamwork'; d.next_focus[0].competency = 'Charm';
    expect(errorsOf(d)).toEqual([expect.stringMatching(/^Observation 1: competency must be one of: Situational Awareness, /), expect.stringMatching(/^Next focus 1: competency must be one of: /)]);
  });
  it('rejects a strength that cites a finding', () => {
    const d = good(); d.strengths[0].evidence = ['F3'];
    expect(errorsOf(d)).toEqual(['Strength 1: "F3" is a finding; a strength cites the events, clearances or injects that went well.']);
  });
  it('rejects scores and ratings in words', () => {
    for (const s of ['Overall score: good.', 'Rated satisfactory.', 'Grade B session.', 'Scored low on scan.', '4 out of 5 met.']) {
      const d = good(); d.summary = s;
      expect(errorsOf(d), s).toEqual([expect.stringMatching(/^summary: no scores, ratings or percentages/)]);
    }
    const d = good(); d.observations[0].text = 'Separation was lost; climb rate and 5 NM / 1000 ft minima were not kept.';
    expect(validateDebrief(d, ctx)).toEqual({ ok: true }); // a climb rate and the minima are not scores
  });
  it('the pseudonym is not a name; a name is a whole word, not part of another one', () => {
    const c = debriefContext({ ...structuredClone(fixture), trainee: 'Andrei' }, { pseudonym: 'T-test' });
    const d = good(); d.summary = 'T-test lost separation once; Andreia is another trainee.';
    expect(validateDebrief(d, c)).toEqual({ ok: true });
    d.summary = 'ANDREI lost separation once.';
    expect(validateDebrief(d, c).errors).toEqual(['summary: names a person; write "the trainee" instead.']);
  });
  it('the prompt says to write "the trainee" and states the length limits', () => {
    expect(SYSTEM).toContain('Write "the trainee" in every text: never the id, and never a name.');
    for (const line of ['- summary: at most 1200 characters (a few sentences);', '- each observation text: at most 600 characters;', '- each strength text: at most 600 characters;', '- each next_focus text: at most 600 characters;', '- at most 5 observations, and at most 12 strengths and 12 focus items.']) expect(SYSTEM, line).toContain(line);
    expect(SYSTEM).toContain('Write at most 5 observations, ordered by safety impact: losses of separation first, then STCA alerts, then the rest.');
    expect(SYSTEM).toContain('Never characterise the trainee');
    expect(SYSTEM).toContain('Never present findings of different kinds as if they were one: a level bust is not a request.');
  });
  it('rejects the trainee\'s or instructor\'s name', () => {
    const d = good(); d.summary = 'ana pop lost separation once.'; d.next_focus[0].text = 'I. Ionescu should brief STCA.';
    expect(errorsOf(d)).toEqual(['summary: names a person; write "the trainee" instead.', 'Next focus 1: names a person; write "the trainee" instead.']);
  });
  it('rejects a wrong shape: not an object, missing or unknown fields, too long, too many', () => {
    expect(errorsOf([])).toEqual(['The answer must be a JSON object.']);
    const { strengths, ...noStrengths } = good();
    expect(errorsOf({ ...noStrengths, score: 7 })).toEqual(['Unknown field "score": only summary, observations, strengths and next_focus.', 'strengths must be a list.']);
    expect(errorsOf({ ...good(), summary: 'x'.repeat(DEBRIEF_LIMITS.summaryChars + 1) })).toEqual(['summary is 1201 characters, 1 over the 1200 limit.']);
    expect(errorsOf({ ...good(), next_focus: Array(DEBRIEF_LIMITS.items + 1).fill(good().next_focus[0]) })).toEqual(['next_focus has 13 items, 1 over the 12 limit.']);
    const d = good(); d.observations[0].rating = 3; d.observations[1].text = ' ';
    expect(errorsOf(d)).toEqual(['Observation 1: unknown field "rating".', 'Observation 2: text must be text.']);
  });
  it('findings need at least one observation; a session without findings may have none', () => {
    expect(errorsOf({ ...good(), observations: [] })).toEqual(['There are findings, so there must be at least one observation explaining them.']);
    const clean = { ...structuredClone(fixture), timeline: [], clearances: [], alerts: [], injects: [] };
    const c = debriefContext(clean, { pseudonym: 'T-test' });
    expect(c.findingIds.size).toBe(0);
    expect(validateDebrief({ summary: 'No findings in this session.', observations: [], strengths: [], next_focus: [] }, c)).toEqual({ ok: true });
  });
  it('parseDebrief: JSON or a plain error', () => {
    expect(parseDebrief('{"a":1}')).toEqual({ ok: true, value: { a: 1 } });
    expect(parseDebrief('Here is the debrief: {').errors[0]).toMatch(/^The answer is not valid JSON/);
  });
});

describe('observations: what happened, at most 5, by safety impact, one kind of finding at a time', () => {
  // fixture: F1 STCA and F5 loss of separation on ROT344 / UAE1839; F2 and F4 late assumes (THY2799, WZZ206);
  // F10 late response to a level bust (UAE1839); F14 late response to an exit level coordination (WZZ605)
  const obs = (text, competency, evidence) => ({ text, competency, evidence });
  const stca = obs('STCA at 01:00; the first clearance came 40 s later and separation was lost at 03:01.', 'Separation & Conflict Resolution', ['F1', 'F5', 'S1', 'C4', 'E4']);
  const assumes = obs('THY2799 and WZZ206 were assumed late.', 'Situational Awareness', ['F2', 'F4', 'E1', 'E2']);
  const with_ = (...o) => ({ ...good(), observations: o });

  it('pass: the STCA and the loss of separation of one pair together (one chain of events), two late assumes together (one kind)', () => {
    expect(validateDebrief(with_(stca, assumes), ctx)).toEqual({ ok: true });
  });
  it('fail: a level bust grouped with a coordination answered late, on different aircraft (the F9 case of the first real run)', () => {
    expect(errorsOf(with_(stca, obs('Two late responses: the level bust and one of the requests.', 'Situational Awareness', ['F10', 'F14'])))).toEqual([
      'Observation 2: groups F10 (late response, level bust) with F14 (late response, exit level coordination): findings of different kinds on different aircraft go in separate observations.'
    ]);
  });
  it('fail: a loss of separation after a late assume: order by safety impact', () => {
    expect(errorsOf(with_(assumes, stca))).toEqual(['Observation 2: order the observations by safety impact: losses of separation first, then STCA alerts, then the rest.']);
  });
  it('fail: more than 5 observations', () => {
    const late = id => obs('Assumed late.', 'Situational Awareness', [id]);
    expect(errorsOf(with_(stca, late('F2'), late('F4'), late('F2'), late('F4'), late('F2')))).toEqual(['observations has 6 items, 1 over the 5 limit: keep the 5 with the most safety impact.']);
  });
  it('fail: words that characterise the trainee; pass: describing what happened', () => {
    for (const [t, w] of [['The trainee loses the picture after 03:01.', 'loses the picture'], ['The trainee struggled with the STCA.', 'struggled'], ['A careless transfer.', 'careless'], ['Excellent scan.', 'Excellent'], ['Poor coordination.', 'Poor'], ['The trainee lacks a scan.', 'lacks']]) {
      const d = good(); d.summary = t;
      expect(errorsOf(d), t).toEqual([`summary: "${w}" characterises the trainee; describe what happened and leave judgements to the instructor.`]);
    }
    const d = good(); d.summary = 'Separation was lost at 03:01, 40 s after the first clearance; callsign confusion was not part of this session.';
    expect(validateDebrief(d, ctx)).toEqual({ ok: true });
  });
});

describe('every id named in an observation\'s text is in its evidence', () => {
  // busy2-debrief.json, observation 5: cited F11 (a level request) and wrote "(a Communication finding, F7)"
  // without citing F7, so the rule on findings of different kinds never saw it
  const obs = (text, competency, evidence) => ({ text, competency, evidence });
  const late = obs('THY2799 was assumed 70 s after it was transferred (F2).', 'Situational Awareness', ['F2', 'E1', 'C1']);
  const with_ = (...o) => ({ ...good(), observations: o });

  it('pass: the ids the text names are all cited', () => {
    expect(validateDebrief(with_(obs('STCA S1 at 01:00; first clearance C4 after 40 s; separation lost at 03:01 (F1, F5).', 'Separation & Conflict Resolution', ['F1', 'F5', 'S1', 'C4', 'E4']), late), ctx)).toEqual({ ok: true });
  });
  it('fail: a finding named in passing but not cited (the busy2.json case)', () => {
    const o = obs('THY2799 was assumed late. Separately, THY2605 was transferred at FL340 (a Coordination finding, F7).', 'Situational Awareness', ['F2', 'E1']);
    expect(errorsOf(with_(o))).toEqual(['Observation 1: the text names F7 but the evidence does not cite it; cite every id the text names.']);
  });
  it('closing the loophole: cited, the same text breaks the rule on different kinds, as it should', () => {
    const o = obs('THY2799 was assumed late. Separately, THY2605 was transferred at FL340 (a Coordination finding, F7).', 'Situational Awareness', ['F2', 'F7', 'E1']);
    expect(errorsOf(with_(o))).toEqual(['Observation 1: groups F2 (late assume) with F7 (wrong exit level): findings of different kinds on different aircraft go in separate observations.']);
  });
  it('fail: an event, clearance, inject or alert named but not cited, or not in the record at all; strengths too', () => {
    expect(errorsOf(with_(obs('First clearance C4 after the alert S1 (F1).', 'Separation & Conflict Resolution', ['F1', 'S1'])))).toEqual(['Observation 1: the text names C4 but the evidence does not cite it; cite every id the text names.']);
    expect(errorsOf(with_(obs('See E404 (F2).', 'Situational Awareness', ['F2'])))).toEqual(['Observation 1: the text names E404 but the evidence does not cite it; cite every id the text names (and E404 is not in this record).']);
    const d = good(); d.strengths[0].text = 'The level request was answered after 30 s (I4, I5).';
    expect(errorsOf(d)).toEqual(['Strength 1: the text names I5 but the evidence does not cite it; cite every id the text names.']);
  });
  it('levels, callsigns and other words with digits are not ids', () => {
    expect(validateDebrief(with_(obs('THY2605 at FL340 (F7); agreed FL110.', 'Coordination', ['F7', 'E6'])), ctx)).toEqual({ ok: true });
  });
});

describe('numbers: only those in the input, counts only as the session has them', () => {
  const summary = t => { const d = good(); d.summary = t; return errorsOf(d); };
  it('pass: "N of M" and "N/M" when they are counts in the overview', () => {
    for (const t of ['2 of 3 requests were answered.', '2/3 requests answered.', '1 of 5 graded objectives was met, 4 of 5 were not.', '3 of 14 findings are STCA alerts; 2 of 14 are late assumes.', 'All 6 of 6 injects fired.', 'Separation: 1 of 4 inject objectives met.']) expect(summary(t), t).toEqual([]);
  });
  it('fail: "N of M" or "N/M" that is not a count in this session', () => {
    expect(summary('4 of 7 injects went well.')).toEqual(['summary: "4 of 7" is not a count in this session (requests answered, injects fired, objectives met or not met, findings of a type out of all findings).']);
    expect(summary('2/5 requests answered.')).toEqual([expect.stringMatching(/^summary: "2\/5" is not a count in this session/)]);
    expect(summary('3 of 3 requests answered.')).toEqual([expect.stringMatching(/^summary: "3 of 3" is not a count/)]);
  });
  it('fail: percentages, x/10 and x/100, even when the numbers are in the input', () => {
    expect(summary('Met 85% of the objectives.')).toEqual(['summary: no percentages ("85%").']);
    expect(summary('About 60 percent on time.')).toEqual(['summary: no percentages ("60 percent").']);
    expect(summary('Separation 7/10.')).toEqual(['summary: "7/10" reads as a score; no x/10 or x/100.']);
    expect(summary('Overall 45/100.')).toEqual(['summary: "45/100" reads as a score; no x/10 or x/100.']);
    expect(summary('Separation: 7 / 10 today')).toEqual(['summary: "7 / 10" reads as a score; no x/10 or x/100.']);
  });
  it('pass: times, measured values, limits, levels and distances from the record', () => {
    expect(summary('At 03:01, 40 s after the alert, separation was 0.08 NM and 300 ft against 5 NM and 1,000 ft; THY1146 left at FL 240, agreed FL350.')).toEqual([]);
  });
  it('fail: a number that is not in the record', () => {
    expect(ctx.numbers.has('913')).toBe(false);
    expect(summary('The first clearance came after 913 s.')).toEqual(['summary: the number 913 is not in the record; use only the numbers you read.']);
    expect(summary('Separation was 0.07 NM.')).toEqual(['summary: the number 0.07 is not in the record; use only the numbers you read.']);
    expect(ctx.numbers.has('71')).toBe(false);
    const d = good(); d.observations[1].text = 'THY2799 was assumed 71 s after it was transferred.';
    expect(errorsOf(d)).toEqual(['Observation 2: the number 71 is not in the record; use only the numbers you read.']);
  });
  it('numbers inside ids, callsigns and levels are not checked as numbers (the ids are checked as evidence)', () => {
    expect(summary('F12 and E18 concern WZZ605 at FL330.')).toEqual([]);
  });
  it('the counts the input allows', () => {
    for (const p of ['2/3', '6/6', '1/5', '4/5', '1/4', '3/4', '3/14', '2/14', '1/14']) expect(ctx.pairs.has(p), p).toBe(true);
    expect(ctx.pairs.has('5/14')).toBe(false);
  });
});

describe('pseudonymisation is structural: ids, callsigns, numbers and times are never rewritten', () => {
  // The first real run had a trainee named "1": a text search put the pseudonym inside F1, C17 and UAE1839.
  const OBJECTIVE = 'Help NAME keep the picture: 1 conflict, ROT flights, plan A, then sector C.';
  const named = name => ({ ...structuredClone(fixture), trainee: name, instructor: 'I. Ionescu', remarks: `${name} rushed it. I. Ionescu`,
    scenario: { ...structuredClone(fixture.scenario), title: `Suggested for ${name}`, objective: OBJECTIVE.replace('NAME', name), criteria: [...fixture.scenario.criteria, `${name} answers every request`] } });
  const sent = c => [c.overview, ...['list_findings', 'get_events', 'get_clearances', 'get_aircraft', 'get_grading'].flatMap(n => ['THY2799', 'UAE1839', 'ROT344', 'WZZ605', 'BAW10'].map(cs => JSON.parse(c.run(n, { from: 0, to: 9999, callsign: cs, inject: 'I2' }).content)))];
  const tools = c => JSON.stringify(sent(c).slice(1));
  const strings = v => (typeof v === 'string' ? [v] : Array.isArray(v) ? v.flatMap(strings) : v && typeof v === 'object' ? Object.values(v).flatMap(strings) : []);
  const baseline = debriefContext(named('Zed Quill'), { pseudonym: 'T-test' });

  for (const name of ['1', 'A', 'C', 'ROT', 'Andrei']) it(`a trainee named "${name}": every id, callsign, number and time comes through unchanged, and the name is not sent`, () => {
    const c = debriefContext(named(name), { pseudonym: 'T-6921b701' });
    // the tool results are the same as for any other name, byte for byte
    expect(tools(c)).toBe(tools(baseline));
    const f = JSON.parse(c.run('list_findings', {}).content);
    expect(f.map(x => x.id)).toEqual(['F1', 'F2', 'F3', 'F4', 'F5', 'F6', 'F7', 'F8', 'F9', 'F10', 'F11', 'F12', 'F13', 'F14']);
    expect(f[0]).toMatchObject({ aircraft: ['ROT344', 'UAE1839'], rests_on: ['S1', 'C4', 'E4'], time: '01:00', measured: { value: 40 } });
    expect(JSON.parse(c.run('get_clearances', { callsign: 'WZZ605' }).content).map(x => x.id)).toEqual(['C11', 'C12']);
    expect(JSON.stringify(sent(c))).not.toContain('T-6921b701' + '8'); // nothing glued to the pseudonym
    // the overview: the same apart from the trainee and the free text
    const { trainee, objective, criteria, left_out, ...rest } = c.overview, { trainee: t0, objective: o0, criteria: c0, left_out: l0, ...rest0 } = baseline.overview;
    expect(rest).toEqual(rest0);
    expect(trainee).toBe('T-6921b701');
    // the name is never a value, and never a whole word in the free text; remarks and title are not sent
    expect(strings(sent(c)).filter(v => v.toLowerCase() === name.toLowerCase())).toEqual([]);
    for (const t of [objective, ...criteria]) expect(t).not.toMatch(new RegExp(`(?<![\\p{L}\\p{N}_])${name}(?![\\p{L}\\p{N}_])`, 'iu'));
    expect(JSON.stringify(sent(c))).not.toMatch(/rushed|Suggested for|Ionescu/);
    if (name === 'Andrei') expect(JSON.stringify(sent(c))).not.toMatch(/andrei/i); // a real name: nowhere at all
  });

  it('free text: a name of 2+ letters is replaced as a whole word, any case; a short or numeric one drops the text', () => {
    expect(freeText('Help Andrei and ANDREI; Andreia stays.', ['Andrei'], 'T-x')).toBe('Help T-x and T-x; Andreia stays.');
    expect(freeText('ROT flights and ROT344.', ['ROT'], 'T-x')).toBe('T-x flights and ROT344.');
    expect(freeText('Ana  Pop keeps the picture.', ['Ana Pop'], 'T-x')).toBe('T-x keeps the picture.');
    expect(freeText('1 conflict in sector 12.', ['1'], 'T-x')).toBeNull();
    expect(freeText('Sector 12, FL310, UAE1839.', ['1'], 'T-x')).toBe('Sector 12, FL310, UAE1839.'); // "1" only inside numbers and ids: kept
    expect(freeText('plan A', ['A'], 'T-x')).toBeNull();
    expect([replaceableName('1'), replaceableName('A'), replaceableName('42'), replaceableName('Al'), replaceableName('ROT')]).toEqual([false, false, false, true, true]);
  });
  it('the overview says when free text was left out', () => {
    const c = debriefContext(named('1'), { pseudonym: 'T-x' });
    expect(c.overview.objective).toBe('(left out: may hold names)');
    expect(c.overview.criteria).toEqual(fixture.scenario.criteria.concat(['T-x answers every request'.replace('T-x', '1')]).filter(t => !/^1 /.test(t)));
    expect(c.overview.left_out).toBe('Parts of the objective or criteria were left out: they may hold names.');
    expect(debriefContext(named('Andrei'), { pseudonym: 'T-x' }).overview).toMatchObject({ objective: 'Help T-x keep the picture: 1 conflict, ROT flights, plan A, then sector C.' });
  });
  it('a debrief for a trainee named "1" validates: the name check reads whole words, not digits in ids', async () => {
    const c = debriefContext(named('1'), { pseudonym: 'T-6921b701' });
    expect(validateDebrief(good(), c)).toEqual({ ok: true });
  });
});

describe('debrief tools', () => {
  const call = (name, input) => JSON.parse(ctx.run(name, input).content);

  it('five read-only tools, strict, with closed schemas', () => {
    expect(DEBRIEF_TOOLS.map(t => t.name)).toEqual(['list_findings', 'get_events', 'get_clearances', 'get_aircraft', 'get_grading']);
    for (const t of DEBRIEF_TOOLS) expect(t).toMatchObject({ strict: true, input_schema: { type: 'object', additionalProperties: false } });
  });
  it('list_findings: every finding with its ids, measured value, limit and competency', () => {
    const fs = call('list_findings', {});
    expect(fs.map(f => f.id)).toEqual(findingsOf(fixture).map(f => f.id));
    expect(fs[0]).toMatchObject({ id: 'F1', time: '01:00', type: 'stca_unresolved', competency: 'Separation & Conflict Resolution', rests_on: ['S1', 'C4', 'E4'], measured: { value: 40, unit: 's' } });
  });
  it('get_events: the timeline between two times, both included; a bad range is an error', () => {
    expect(call('get_events', { from: 180, to: 192 }).map(e => [e.id, e.time, e.kind])).toEqual([['E3', '03:00', 'info'], ['E4', '03:01', 'alert'], ['E5', '03:12', 'warning'], ['E6', '03:12', 'warning']]);
    expect(call('get_events', { from: 200, to: 100 })).toEqual({ error: 'from and to must be whole seconds, 0 <= from <= to.' });
    expect(ctx.run('get_events', { from: -1, to: 5 }).ok).toBe(false);
  });
  it('get_clearances: one aircraft\'s clearances with how each ended', () => {
    expect(call('get_clearances', { callsign: 'THY2799' }).map(c => [c.id, c.text, c.result])).toEqual([['C1', 'assume', 'ok'], ['C2', 'climb FL360', 'blocked'], ['C3', 'climb FL360', 'ok']]);
    expect(call('get_clearances', { callsign: 'XXX1' })).toEqual({ error: 'No clearances for XXX1 in this record.' });
  });
  it('get_aircraft: events, clearances, STCA alerts with the response time, injects and findings', () => {
    const a = call('get_aircraft', { callsign: 'UAE1839' });
    expect(a.events.map(e => e.id)).toEqual(['E4', 'E9', 'E11']);
    expect(a.clearances.map(c => c.id)).toEqual(['C4']);
    expect(a.stca_alerts).toEqual([{ id: 'S1', with: 'ROT344', start: '01:00', predicted: '01:00', separation_lost: '03:01', ended: '05:44', closest_nm: 0.08, closest_ft: 300, our_traffic: true, first_on_your_frequency: '01:00', response_counted_from: '01:00', response_s: 40, response_clearance: 'C4' }]);
    expect(a.injects).toEqual(['I2']);
    expect(a.findings).toEqual(['F1', 'F5', 'F10']);
    expect(call('get_aircraft', { callsign: 'NOPE1' })).toEqual({ error: 'NOPE1 is not in this record.' });
  });
  it('get_grading: an inject with its objective, result and timeline events', () => {
    const g = call('get_grading', { inject: 'I5' });
    expect(g).toMatchObject({ id: 'I5', type: 'COORD_REQUEST', fired: '18:00', acts_on: 'WZZ605', objective: 'Answered within 60 s, and the aircraft leaves at the agreed level', result: { state: 'not met', t: 85 } });
    expect(g.events.map(e => e.id)).toEqual(['E16', 'E18']);
    expect(call('get_grading', { inject: 'I9' })).toEqual({ error: 'No inject I9; the injects are I1, I2, I3, I4, I5, I6.' });
  });
  it('an alert with no response and still open at the end; an inject with no target or result; a record with no names or injects', () => {
    expect(call('get_aircraft', { callsign: 'LOT688' }).stca_alerts).toEqual([{ id: 'S5', with: 'DLH65', start: '15:00', predicted: '15:00', separation_lost: null, ended: '17:10', closest_nm: null, closest_ft: null, our_traffic: true, first_on_your_frequency: '15:00', response_counted_from: '15:00', response_s: null, response_clearance: null }]);
    expect(call('get_aircraft', { callsign: 'SWR20' }).stca_alerts[0]).toMatchObject({ ended: 'after the session', response_s: 70 });
    const r = { ...structuredClone(fixture), trainee: '', instructor: '' };
    r.injects[1] = { ...r.injects[1], target: null, result: null, status: 'pending', firedAt: null };
    const c = debriefContext(r, { pseudonym: 'T-unnamed' });
    expect(c.names).toEqual([]);
    expect(c.overview.injects[1]).toMatchObject({ id: 'I2', status: 'pending', result: null });
    expect(JSON.parse(c.run('get_grading', { inject: 'I2' }).content)).toMatchObject({ fired: null, acts_on: null, result: null });
    expect(c.overview.objective).toBe(fixture.scenario.objective);
    const none = debriefContext({ ...structuredClone(fixture), injects: [] }, { pseudonym: 'T-x' });
    expect(JSON.parse(none.run('get_grading', { inject: 'I1' }).content)).toEqual({ error: 'No inject I1; the injects are none.' });
    expect(JSON.parse(none.run('list_findings').content).length).toBeGreaterThan(0); // no input given
  });
  it('an unknown tool is an error result', () => {
    expect(ctx.run('get_remarks', {})).toEqual({ ok: false, content: JSON.stringify({ error: 'Unknown tool get_remarks.' }) });
  });
  it('the overview: the session, statistics, injects and competency counts; the trainee as a pseudonymous id', () => {
    expect(ctx.overview).toMatchObject({ trainee: 'T-test', session: { sector: 'ARGES (ARG)', minutes: 20 }, findings: 14, alert_log: 'recorded; an STCA response time counts from when the trainee could first clear either aircraft, if later than the alert' });
    expect(ctx.overview.competencies).toHaveLength(10);
    expect(ctx.overview.objective).toBe('Help T-test keep the picture during a level bust.'); // a name typed in a text is replaced
  });
  it('never sent: names, remarks, snapshots, the replay actions, the trainee\'s view, the record id, the date, the scenario title', () => {
    const r = record();
    r.snapshots = [{ t: 120, kind: 'inject', label: 'x', image: 'data:image/jpeg;base64,/9j/4AAQ', w: 8, h: 5 }];
    r.replay = { injects: [], wind: [], actions: [{ t: 5, op: 'command', args: ['XQZ987 H123'] }] };
    r.views = [{ t: 0, cx: 4321.5, cy: -8765.5, hw: 55.5, hh: 33.5 }];
    const c = debriefContext(r, { pseudonym: 'T-test' });
    const everything = JSON.stringify([c.overview, ...['list_findings', 'get_events', 'get_clearances', 'get_aircraft', 'get_grading'].flatMap(n => ['THY2799', 'UAE1839', 'ROT344', 'WZZ605'].map(cs => c.run(n, { from: 0, to: 9999, callsign: cs, inject: 'I2' }).content))]);
    for (const s of ['Ana Pop', 'ANA POP', 'Ionescu', 'rushed', 'data:image', r.savedAt, r.id, '2026-11-12', 'Suggested for', 'XQZ987', '4321.5', '8765.5', '"hw"']) expect(everything, s).not.toContain(s);
  });
});

describe('version 4 records: the STCA first-clearable time reaches the model', () => {
  it('the fixture is a version 4 record and opens as the current one, its start control not logged', () => {
    expect(fixture.schemaVersion).toBe(4);
    expect(validateRecord(fixture, countries)).toMatchObject({ ok: true, record: { schemaVersion: SCHEMA_VERSION, startControl: 'not logged' } });
  });
  it('get_aircraft: when either aircraft was first on the frequency, and from when the response counts (S7: 19:10, 45 s)', () => {
    expect(JSON.parse(ctx.run('get_aircraft', { callsign: 'KLM88' }).content).stca_alerts).toEqual([{
      id: 'S7', with: 'TAP77', start: '18:20', predicted: '18:20', separation_lost: null, ended: 'after the session', closest_nm: null, closest_ft: null,
      our_traffic: true, first_on_your_frequency: '19:10', response_counted_from: '19:10', response_s: 45, response_clearance: 'C13'
    }]);
    // the times the model can now quote are numbers the validator accepts
    const d = good(); d.observations[0].text = 'STCA at 01:00, cleared 40 s later (C4), separation lost at 03:01 (F1, S1, E4).';
    d.summary = 'KLM88 was first on the frequency at 19:10; the clearance came 45 s after that.';
    expect(validateDebrief(d, ctx)).toEqual({ ok: true });
  });
  it('a record saved by the simulator now (the current version) opens, and the overview says how the response counts', () => {
    const sim = new Sim(C);
    sim.load(buildLocalScenario(C, { sector: 'ARG', difficulty: 'advanced', duration: 20, seed: 4127, objective: 'x' }));
    while (!sim.ended) sim.step();
    const rec = JSON.parse(JSON.stringify(buildRecord(sim, { country: 'RO', savedAt: '2026-12-19T09:00:00.000Z', trainee: 'Ana Pop' })));
    expect(rec.schemaVersion).toBe(SCHEMA_VERSION);
    expect(validateRecord(rec, countries).ok).toBe(true);
    const c = debriefContext(rec, { pseudonym: 'T-x' });
    expect(c.overview.alert_log).toMatch(/^recorded; an STCA response time counts from when the trainee could first clear/);
    const ours = rec.alerts.find(a => a.ours);
    const seen = JSON.parse(c.run('get_aircraft', { callsign: ours.a }).content).stca_alerts.find(a => a.id === ours.id);
    expect(seen.first_on_your_frequency).toMatch(/^\d\d:\d\d$/);
  });
  it('a version 3 record: no first-clearable times, and the overview says the response counts from the alert\'s start', () => {
    const v3 = { ...structuredClone(fixture), schemaVersion: 3, alerts: fixture.alerts.map(({ clearableAt, ...a }) => a) };
    const c = debriefContext(v3, { pseudonym: 'T-x' });
    expect(c.overview.alert_log).toBe("recorded without first-clearable times (saved before version 4): an STCA response time counts from the alert's start");
    expect(JSON.parse(c.run('get_aircraft', { callsign: 'KLM88' }).content).stca_alerts[0]).toMatchObject({ first_on_your_frequency: null, response_counted_from: '18:20', response_s: 95 });
  });
});

describe('session times are checked whole (los.json: "26" and "35" were times, not derived values)', () => {
  // both los.json runs were rejected for "the number 26/35 is not in the record": the model had quoted
  // C6 (ROT344 transfer) at 06:26 and C7 at 06:35, which the tools print, while the numbers held only the
  // record's seconds (386, 395), so "06:26" was read as 06 and 26
  const r = structuredClone(fixture);
  r.clearances.push({ id: 'C14', t: 386, cs: 'THY2799', text: 'transfer at FL360', result: 'ok' });
  const c = debriefContext(r, { pseudonym: 'T-x' });
  it('a time the tools print is accepted, though its parts are not numbers of the record', () => {
    expect(c.numbers.has('26')).toBe(false);
    expect(JSON.parse(c.run('get_clearances', { callsign: 'THY2799' }).content)).toEqual(expect.arrayContaining([expect.objectContaining({ id: 'C14', time: '06:26' })]));
    expect(numberErrors('x', 'THY2799 was transferred at 06:26 (C14).', c)).toEqual([]);
  });
  it('every time of an event, clearance, alert or inject is one the validator knows', () => {
    for (const t of [...r.timeline, ...r.clearances, ...r.alerts].map(x => x.t)) expect(numberErrors('x', `at ${fmtT(t)}`, c)).toEqual([]);
  });
  it('a time not in the record is rejected as a time', () => {
    expect(numberErrors('x', 'the transfer came at 06:27', c)).toEqual(['x: the time 06:27 is not in the record; use only the times you read.']);
  });
});

describe('advice only for aircraft under the trainee\'s control (busy.json: "assumed or not")', () => {
  it('get_aircraft, a version 4 record (start control not logged): the control state, inferred and said so', () => {
    const ctl = cs => JSON.parse(ctx.run('get_aircraft', { callsign: cs }).content).control;
    expect(ctx.overview.start_control).toMatch(/^not logged \(saved before version 5\)/);
    expect(ctl('THY2799')).toEqual({ state: 'assumed by the trainee', inferred: false, assumed: '01:10', assumed_by: 'trainee', transferred: null, note: "assumed by the trainee at 01:10: the trainee's aircraft from then to the end of the session" });
    // transferred with no assume in the log: a transfer needs an assumed aircraft, so it was assumed at the
    // start (traffic in the sector then is assumed without a log entry before version 5). It used to be
    // called "never assumed": the eval found the debriefs repeating that (docs/DEBRIEF-EVAL.md, case 21)
    expect(ctl('THY1146')).toMatchObject({ state: 'assumed at the start (inferred)', inferred: true, assumed: null, transferred: '06:40' });
    expect(ctl('THY1146').note).toMatch(/^the trainee transferred it at 06:40, which needs an assumed aircraft.*Do not say it was never assumed\.$/);
    // only actions, no assume and no transfer: on the frequency, assumed at the start or pending
    expect(ctl('ROT344')).toMatchObject({ state: 'cleared by the trainee (inferred)', inferred: true, assumed: null, transferred: null });
  });
  it('get_aircraft, a version 5 record: assumed at the start (a system entry), assumed by the trainee, or never assumed', () => {
    const sim = new Sim(C);
    sim.load(buildLocalScenario(C, { sector: 'ARG', difficulty: 'intermediate', duration: 20, seed: 4127, objective: 'x' }));
    const start = sim.clearances.map(c => c.cs);
    expect(start.length).toBeGreaterThan(0);
    expect(sim.clearances.every(c => c.t === 0 && c.text === 'assumed at start' && c.by === 'system')).toBe(true);
    let pending = null;
    while (!sim.ended) {
      for (const a of sim.ac) if (a.ctl === 'pend' && !start.includes(a.cs)) { if (!pending) pending = a.cs; else if (a.cs !== pending && !sim.clearances.some(c => c.cs === a.cs)) sim.assume(a.id); }
      sim.step();
    }
    const rec = JSON.parse(JSON.stringify(buildRecord(sim, { country: 'RO', savedAt: '2026-12-21T09:00:00.000Z', trainee: '' })));
    const c = debriefContext(rec, { pseudonym: 'T-x' }), ctl = cs => JSON.parse(c.run('get_aircraft', { callsign: cs }).content).control;
    expect(c.overview.start_control).toMatch(/^logged:/);
    expect(ctl(start[0])).toMatchObject({ state: 'assumed at the start', inferred: false, assumed: '00:00', assumed_by: 'system, at the start of the session' });
    expect(JSON.parse(c.run('get_clearances', { callsign: start[0] }).content)[0]).toMatchObject({ id: 'C1', time: '00:00', text: 'assumed at start', by: expect.stringMatching(/^system: .*not a trainee action$/) });
    const assumed = rec.clearances.find(x => x.text === 'assume');
    expect(ctl(assumed.cs)).toMatchObject({ state: 'assumed by the trainee', assumed_by: 'trainee' });
    expect(ctl(pending)).toEqual({ state: 'never assumed', inferred: false, assumed: null, assumed_by: null, transferred: null, note: 'never assumed by the trainee: advice is to assume it first, then clear it' });
    expect(idleReason(rec)).toBeNull(); // the trainee assumed flights
  });
  it('the eval records where the debriefs said "never assumed" (case 21): get_aircraft now gives the real state', () => {
    const gold = n => JSON.parse(fs.readFileSync(new URL(`../eval/golden/${n}.json`, import.meta.url), 'utf8'));
    const states = (n, list) => { const c = debriefContext(gold(n), { pseudonym: 'T-x' }); return list.map(cs => JSON.parse(c.run('get_aircraft', { callsign: cs }).content).control.state); };
    // easy (version 1): "ROT344, UAE1839 and THY2605 were never assumed by the trainee in this record, but they were still given clearances and transferred"
    expect(states('easy', ['ROT344', 'UAE1839', 'THY2605', 'THY2536'])).toEqual(['assumed at the start (inferred)', 'assumed at the start (inferred)', 'assumed at the start (inferred)', 'assumed by the trainee']);
    // busy2 (version 3): "the trainee never assumed either aircraft but cleared them: WZZ2719 climb FL360 at 00:44 (C6)"
    expect(states('busy2', ['WZZ2719', 'ROT266', 'DLH753'])).toEqual(['assumed at the start (inferred)', 'assumed at the start (inferred)', 'assumed by the trainee']);
    // gen-routine-ner (version 5, logged): "The record shows WZZ728 and BAW553 were never assumed by the trainee."
    expect(states('gen-routine-ner', ['WZZ728', 'BAW553'])).toEqual(['assumed at the start', 'assumed at the start']);
    expect(gold('gen-routine-ner').clearances.filter(c => c.by === 'system').map(c => [c.id, c.cs, c.t])).toEqual(expect.arrayContaining([[expect.stringMatching(/^C\d$/), 'WZZ728', 0], [expect.stringMatching(/^C\d$/), 'BAW553', 0]]));
    // and nowhere does a tool call an aircraft "never assumed" that the record shows assumed or transferred
    for (const n of ['easy', 'busy2', 'los', 'gen-routine-ner', 'gen-stca-arg', 'gen-requests-ner']) {
      const r = gold(n), c = debriefContext(r, { pseudonym: 'T-x' });
      for (const cs of new Set(r.clearances.map(x => x.cs))) {
        const k = JSON.parse(c.run('get_aircraft', { callsign: cs }).content).control;
        if (r.clearances.some(x => x.cs === cs && x.result === 'ok' && (x.text === 'assume' || x.by === 'system' || /^transfer\b/.test(x.text)))) expect(k.state, `${n} ${cs}`).not.toBe('never assumed');
      }
    }
  });
  it('idle: the system entries are not controller input', () => {
    const sim = new Sim(C);
    sim.load(buildLocalScenario(C, { sector: 'ARG', difficulty: 'intermediate', duration: 20, seed: 4127, objective: 'x' }));
    while (!sim.ended) sim.step();
    const rec = JSON.parse(JSON.stringify(buildRecord(sim, { country: 'RO', trainee: '' })));
    expect(rec.clearances.length).toBeGreaterThan(0);
    expect(idleReason(rec)).toMatch(/^No controller input/);
  });
  it('the prompt says to advise clearances only under control, and to assume first', () => {
    expect(SYSTEM).toContain("Advise a clearance only for an aircraft under the trainee's control at that time");
    expect(SYSTEM).toContain('For an aircraft the trainee never assumed, the advice is to assume it first; never advise acting on an aircraft "assumed or not".');
    expect(SYSTEM).toContain('Say an aircraft was never assumed only when its control state is "never assumed"; when the state is inferred or unknown, do not say it was never assumed.');
  });
  it('fail: the busy.json observation 1 advice', () => {
    const d = good(); d.observations[0].text = 'Separation was lost at 03:01 (F1, S1, E4). Discussion point: give a level or heading as soon as two aircraft converge, assumed or not.';
    expect(validateDebrief(d, ctx).errors).toEqual(['Observation 1: "assumed or not": advise clearances only for aircraft under the trainee\'s control; for one it never assumed, the advice is to assume it first.']);
    for (const t of ['Give a heading whether or not it was assumed.', 'Act even if they were not yet assumed.', 'Turn one aircraft regardless of control.', 'Clear ROT344 without assuming it first.']) {
      const x = good(); x.observations[0].text = `Separation was lost at 03:01 (F1, S1, E4). ${t}`;
      expect(validateDebrief(x, ctx).ok, t).toBe(false);
    }
  });
  it('pass: assume first, then clear; and plain mentions of assuming', () => {
    for (const t of ['Discussion point: assume ROT344 first, then give a level or heading as soon as the pair converges.', 'ROT344 was never assumed.']) {
      const x = good(); x.observations[0].text = `Separation was lost at 03:01 (F1, S1, E4). ${t}`;
      expect(validateDebrief(x, ctx), t).toEqual({ ok: true });
    }
  });
});

describe('no advice to act on traffic already transferred (eval 2026-12-19, easy.json)', () => {
  // easy.json: ROT344 transferred at 09:46, its level bust at 10:00 (I2, F9); THY2536 transferred at 16:38,
  // its request at 17:00 (I3, F10). Records from before #53 can hold such injects. Read with the stored
  // results (regrade: false): re-graded with the current rules, both injects are not graded and the two
  // findings are gone (src/regrade.js, tests/unit/regrade.test.js), but the rule stays for stored results.
  const easy = JSON.parse(read('tests/eval/golden/easy.json')), c = debriefContext(easy, { pseudonym: 'T-x', regrade: false });
  const obs = text => ({ text, competency: 'Situational Awareness', evidence: ['F9', 'I2', 'E5', 'E7', 'C28'] });
  const answer = (o, focus = 'Keep the scan going.') => ({ summary: 'A session with findings.', observations: [obs(o)], strengths: [], next_focus: [{ text: focus, competency: 'Situational Awareness' }] });
  const DESCRIBED = 'The level bust on ROT344 fired at 10:00 (I2, E5), 14 s after ROT344 was transferred at FL370 at 09:46 (C28). It was not re-cleared within 60 s (F9, E7).';
  it('the tools say so: list_findings and get_grading give after_transfer', () => {
    const f = JSON.parse(c.run('list_findings', {}).content).filter(x => x.after_transfer).map(x => [x.id, x.after_transfer]);
    expect(f).toEqual([['F9', "ROT344 was transferred at 09:46, before this inject fired at 10:00: it was no longer the trainee's aircraft"], ['F10', "THY2536 was transferred at 16:38, before this inject fired at 17:00: it was no longer the trainee's aircraft"]]);
    expect(JSON.parse(c.run('get_grading', { inject: 'I2' }).content).after_transfer).toBe("ROT344 was transferred at 09:46, before this inject fired at 10:00: it was no longer the trainee's aircraft");
    // I1, the CB cell, was placed ahead of THY2605, transferred at 01:24: but requests from any aircraft count
    expect(JSON.parse(c.run('get_grading', { inject: 'I1' }).content).after_transfer).toBeUndefined();
    expect(SYSTEM).toContain('An inject on an aircraft the trainee had already transferred (list_findings and get_grading give after_transfer) was not the trainee\'s to act on');
  });
  it('fail: the eval\'s observation 5, advice to re-clear a bust that came after the transfer', () => {
    const v = validateDebrief(answer(`${DESCRIBED} ROT344 was never assumed in this record. Next time: assume ROT344 before it enters, keep watching its level until it is transferred, and re-clear any deviation from the cleared level within 60 s.`), c);
    expect(v.errors).toEqual(["Observation 1: F9's inject fired after ROT344 was transferred (09:46, inject at 10:00): it was no longer the trainee's aircraft. Say so, and give no advice to act on it (\"Next time: assume ROT344 before it enters, keep watching its level until it is t\")."]);
  });
  it('fail: the eval\'s next focus 3, acting on requests from recently transferred traffic', () => {
    const v = validateDebrief(answer(DESCRIBED, 'Keep listening for and acting on level busts and requests, including those from recently transferred traffic, within 60 s.'), c);
    expect(v.errors).toEqual(['Next focus 1: "listening for and acting on level busts and requests, including those from recently transferred traffic": traffic already transferred is no longer the trainee\'s; give no advice to act on it.']);
  });
  it('pass: describing it, and leaving it to the instructor (as busy2 and the trainee-"1" copy did)', () => {
    expect(validateDebrief(answer(`${DESCRIBED} The instructor may want to check how this inject relates to the transfer before debriefing it as a missed re-clearance.`), c)).toEqual({ ok: true });
  });
  it('pass: the same advice for an inject on the trainee\'s own aircraft is still allowed (no after_transfer)', () => {
    const fx = debriefContext(fixture, { pseudonym: 'T-x' });
    expect([...fx.findingInfo.values()].filter(x => x.afterTransfer)).toEqual([]);
  });
});

describe('findings the observations have no room for are named in the summary (eval 2026-12-19, case 16)', () => {
  // easy.json has 6 kinds of finding for at most 5 observations; the eval's debrief left out F10
  const easy = JSON.parse(read('tests/eval/golden/easy.json')), c = debriefContext(easy, { pseudonym: 'T-x' });
  const answer = summary => ({ summary, observations: [{ text: 'STCA ROT344 / UAE1839 (S1): the first clearance came 65 s after the alert, against a 60 s limit (F1).', competency: 'Separation & Conflict Resolution', evidence: ['F1', 'S1'] }], strengths: [], next_focus: [{ text: 'Keep the scan going.', competency: 'Situational Awareness' }] });
  it('the prompt asks for it, with the ids', () => {
    expect(SYSTEM).toContain('If the findings are of more kinds than the observations can hold, end the summary by naming each finding left out, with its id and in a few words');
  });
  it('pass: the summary names findings left out, with ids that exist (no evidence list there)', () => {
    expect(validateDebrief(answer("A session with 8 findings. Not covered below: F6, WZZ206's late transfer."), c)).toEqual({ ok: true });
    // F10 (THY2536's request, after its transfer) is re-graded "not graded" with the current rules: no finding now
    expect(validateDebrief(answer("Not covered below: F10, THY2536's level request not answered within 60 s."), c).errors).toEqual(['summary: "F10" is not a finding or an event in this record.']);
  });
  it('fail: an id in the summary that is not in the record', () => {
    expect(validateDebrief(answer('Not covered below: F99, a late transfer.'), c).errors).toEqual(['summary: "F99" is not a finding or an event in this record.']);
  });
});

describe('idle sessions stop before the API (busy.json: no controller input)', () => {
  const idle = () => ({ ...structuredClone(fixture), clearances: [] });
  it('a record with no clearances, assumes, transfers or replies has an idle reason; one with any has none', () => {
    expect(idleReason(fixture)).toBeNull();
    expect(idleReason(idle())).toMatch(/^No controller input in this session: .* Nothing was sent\.$/);
  });
  it('the command line stops with exit 3 before the key, the salt or any request', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'idle-'));
    const file = path.join(dir, 'idle.json');
    const rec = idle(); rec.stats = { ...rec.stats, cmds: 0 };
    fs.writeFileSync(file, JSON.stringify(rec));
    const { ANTHROPIC_API_KEY, DEBRIEF_SALT, ...env } = process.env;
    const p = spawnSync(process.execPath, ['scripts/debrief.mjs', file], { cwd: path.resolve(__dirname, '../..'), env, encoding: 'utf8' });
    expect(p.status).toBe(3);
    expect(p.stderr).toMatch(/No controller input in this session/);
    expect(p.stdout).toBe('');
  }, 60000);
});

describe('the agent loop, with a mocked client', () => {
  const msg = (content, stop_reason = 'end_turn', usage = { input_tokens: 1000, output_tokens: 200 }) => ({ content, stop_reason, usage });
  const text = d => msg([{ type: 'text', text: typeof d === 'string' ? d : JSON.stringify(d) }]);
  const toolUse = (...calls) => msg(calls.map(([name, input], k) => ({ type: 'tool_use', id: `tu_${name}_${k}`, name, input })), 'tool_use');
  const client = (...responses) => { const create = vi.fn(); for (const r of responses) create.mockResolvedValueOnce(r); return { messages: { create } }; };
  const run = c => runDebrief({ client: c, record: record(), pseudonym: 'T-test' });

  it('reads the record through the tools, then answers; the answer is validated before it is returned', async () => {
    const c = client(toolUse(['list_findings', {}], ['get_aircraft', { callsign: 'UAE1839' }]), toolUse(['get_events', { from: 60, to: 200 }]), text(good()));
    const r = await run(c);
    expect(r).toMatchObject({ ok: true, debrief: good(), attempts: 1, turns: 3 });
    const calls = c.messages.create.mock.calls.map(x => x[0]);
    // both tool results go back in one user message, matched to their calls
    const second = calls[1].messages;
    expect(second.at(-1).content.map(b => [b.type, b.tool_use_id])).toEqual([['tool_result', 'tu_list_findings_0'], ['tool_result', 'tu_get_aircraft_1']]);
    expect(JSON.parse(second.at(-1).content[1].content).findings).toEqual(['F1', 'F5', 'F10']);
    expect(calls[2].messages.at(-1).content[0].content).toContain('"E4"');
  });
  it('every request: the pinned model, the tools, the JSON schema, prompt caching; no fallback model', async () => {
    const c = client(text(good()));
    const r = await run(c);
    const body = c.messages.create.mock.calls[0][0];
    expect(body).toMatchObject({
      model: DEBRIEF.model, max_tokens: DEBRIEF.maxTokens, tools: DEBRIEF_TOOLS, cache_control: { type: 'ephemeral' },
      output_config: { effort: DEBRIEF.effort, format: { type: 'json_schema', schema: DEBRIEF_SCHEMA } }
    });
    expect(body).not.toHaveProperty('fallbacks');
    expect(body).not.toHaveProperty('betas');
    expect(DEBRIEF.model).toBe('claude-opus-5-5');
    expect(r).toMatchObject({ model: 'claude-opus-5-5', served: ['claude-opus-5-5'] });
  });
  it('a rejected answer gets one retry with the reasons; a corrected answer is accepted', async () => {
    const bad = good(); bad.observations[0].evidence = ['F99']; bad.summary = 'Score: 6/10.';
    const c = client(text(bad), text(good()));
    const r = await run(c);
    expect(r).toMatchObject({ ok: true, attempts: 2, turns: 2 });
    const retry = c.messages.create.mock.calls[1][0].messages.at(-1);
    expect(retry.role).toBe('user');
    expect(retry.content).toContain('Your debrief was rejected:');
    expect(retry.content).toContain('"F99" is not a finding or an event in this record.');
    expect(retry.content).toContain('no scores, ratings or percentages');
  });
  it('rejected twice: no debrief, the reasons are returned', async () => {
    const bad = good(); bad.strengths[0].evidence = ['F1'];
    const r = await run(client(text(bad), text('not json')));
    expect(r.ok).toBe(false);
    expect(r.attempts).toBe(DEBRIEF.retries + 1);
    expect(r.errors[0]).toMatch(/^The answer is not valid JSON/);
    expect(r.draft).toBe('not json'); // the last draft, as it came
  });
  it('rejected to the end: <output>.rejected.json gets the last draft and the errors; the output is not written', async () => {
    const bad = good(); bad.summary = 'x'.repeat(1300);
    // only for length: one retry and two attempts to shorten, four answers, then it stops
    const r = await run(client(text(bad), text(bad), text(bad), text(bad)));
    expect(r).toMatchObject({ ok: false, attempts: 4, shortens: 2, retries: 1, draft: bad, errors: ['summary is 1300 characters, 100 over the 1200 limit.'] });
    const report = rejectedReport(r, { pseudonym: 'T-test', record: fixture });
    expect(report.rejected.map(x => [x.answer, x.errors])).toEqual([1, 2, 3, 4].map(k => [k, ['summary is 1300 characters, 100 over the 1200 limit.']]));
    expect(report).toMatchObject({ trainee: 'T-test', record: fixture.id, model: 'claude-opus-5-5', attempts: 4, errors: r.errors, draft: bad });
    expect(report.note).toMatch(/^Rejected draft by Claude/);
    expect(outputPaths('runs/easy.json', 'out/easy-debrief.json')).toEqual({ out: 'out/easy-debrief.json', rejected: 'out/easy-debrief.rejected.json' });
    expect(outputPaths('runs/easy.json')).toEqual({ out: null, rejected: 'runs/easy.rejected.json' });
    expect(read('.gitignore').split('\n')).toContain('*.rejected.json');
  });
  it('rejected only for length: an attempt that only asks to shorten, saying which field and by how much; the shortened answer is accepted', async () => {
    const long = good(); long.observations[0].text = long.observations[0].text + ' ' + 'The pair kept closing.'.repeat(30);
    const n = long.observations[0].text.length;
    const c = client(text(long), text(good()));
    const r = await run(c);
    expect(r).toMatchObject({ ok: true, attempts: 2, shortens: 1, retries: 0 });
    const asked = c.messages.create.mock.calls[1][0].messages.at(-1).content;
    expect(asked).toBe(`Your debrief is accepted apart from its length. Shorten only these, and keep everything else as it is (the ids, the evidence, the numbers, the order):\n- Observation 1: text is ${n} characters, ${n - 600} over the 600 limit.\nAnswer with the whole JSON object again.`);
    expect(runSummary(r)).toMatch(/· retry: yes \(2 answers, 1 only to shorten\) ·/);
  });
  it('the los.json run: a number not in the record (the retry), then length only twice (two attempts to shorten), then accepted', async () => {
    const number = good(); number.summary = 'The first clearance came 26 s late.';
    const long = good(); long.observations[0].text += ' ' + 'x'.repeat(600);
    const r = await run(client(text(number), text(long), text(long), text(good())));
    expect(r).toMatchObject({ ok: true, attempts: 4, retries: 1, shortens: 2 });
    expect(r.rejected.map(x => x.errors[0])).toEqual(['summary: the number 26 is not in the record; use only the numbers you read.', expect.stringMatching(/^Observation 1: text is \d+ characters/), expect.stringMatching(/^Observation 1: text is \d+ characters/)]);
  });
  it('a mixed rejection (length and a number not in the record) keeps the one-retry rule', async () => {
    const mixed = good(); mixed.summary = 'x'.repeat(1300) + ' after 913 s';
    const c = client(text(mixed), text(mixed), text(good()));
    const r = await run(c);
    expect(r).toMatchObject({ ok: false, attempts: 2, retries: 1, shortens: 0 });
    expect(r.errors).toEqual(['summary is 1312 characters, 112 over the 1200 limit.', 'summary: the number 913 is not in the record; use only the numbers you read.']);
    expect(c.messages.create.mock.calls[1][0].messages.at(-1).content).toMatch(/^Your debrief was rejected:/);
    expect(c.messages.create).toHaveBeenCalledTimes(2);
  });
  it('the requests in a run stay at 12 at most, answers and tool rounds together', async () => {
    const long = good(); long.summary = 'x'.repeat(1300);
    const c = client(...Array(9).fill(toolUse(['list_findings', {}])), text(long), text(long), text(long), text(good()));
    const r = await run(c);
    expect(c.messages.create).toHaveBeenCalledTimes(DEBRIEF.turns);
    expect(r).toMatchObject({ ok: false, turns: 12, attempts: 3, errors: ['No answer after 12 rounds of tool calls.'] });
  });
  it('an idle session (no controller input) stops without calling the client', async () => {
    const c = client(text(good()));
    const r = await runDebrief({ client: c, record: { ...record(), clearances: [] }, pseudonym: 'T-test' });
    expect(r).toMatchObject({ ok: false, idle: true, turns: 0, attempts: 0, cost: 0 });
    expect(c.messages.create).not.toHaveBeenCalled();
    expect(runSummary(r)).toMatch(/^model claude-opus-5-5 · 0 requests · retry: no · .* US\$0\.0000/);
  });
  it('a refusal, an answer cut off, or too many tool rounds: no debrief', async () => {
    const refused = await run(client({ ...msg([], 'refusal'), stop_details: { category: 'cyber' } }));
    expect(refused.errors).toEqual(['Claude (claude-opus-5-5) declined to write this debrief (category: cyber). No debrief was written, and no other model was tried.']);
    expect(refused.turns).toBe(1); // it stops: nothing is resent
    expect((await run(client(msg([{ type: 'text', text: '{"summ' }], 'max_tokens')))).errors).toEqual(['The answer was cut off at the token limit.']);
    const loop = client(...Array(DEBRIEF.turns).fill(toolUse(['list_findings', {}])));
    expect(await run(loop)).toMatchObject({ ok: false, turns: DEBRIEF.turns, errors: [`No answer after ${DEBRIEF.turns} rounds of tool calls.`] });
  });
  it('a bad tool call comes back as an error result, and the loop goes on', async () => {
    const c = client(toolUse(['get_grading', { inject: 'I42' }]), text(good()));
    expect((await run(c)).ok).toBe(true);
    expect(c.messages.create.mock.calls[1][0].messages.at(-1).content[0]).toMatchObject({ is_error: true });
  });
  it('nothing sent names the trainee or the instructor, or carries the remarks or snapshots', async () => {
    const r = record(); r.snapshots = [{ t: 1, kind: 'los', label: 'x', image: 'data:image/jpeg;base64,/9j/4AAQ', w: 8, h: 5 }];
    const c = client(toolUse(['list_findings', {}], ['get_aircraft', { callsign: 'ROT344' }], ['get_grading', { inject: 'I3' }]), text(good()));
    await runDebrief({ client: c, record: r, pseudonym: 'T-test' });
    const sent = JSON.stringify(c.messages.create.mock.calls);
    for (const s of ['Ana Pop', 'ANA POP', 'Ionescu', 'rushed', 'data:image', r.savedAt]) expect(sent, s).not.toContain(s);
    expect(sent).toContain('T-test');
  });
  it('tokens and cost are added up over the requests', async () => {
    const r = await run(client(toolUse(['list_findings', {}]), msg([{ type: 'text', text: JSON.stringify(good()) }], 'end_turn', { input_tokens: 2000, cache_read_input_tokens: 10000, cache_creation_input_tokens: 500, output_tokens: 800 })));
    expect(r.usage).toEqual({ input: 3000, cacheWrite: 500, cacheRead: 10000, output: 1000 });
    expect(r.cost).toBeCloseTo((3000 * 4 + 500 * 5 + 10000 * 0.2 + 1000 * 20) / 1e6, 10);
    expect(costOf({ input: 1e6, cacheWrite: 0, cacheRead: 0, output: 0 })).toBe(4);
  });
  it('an API error stops the run with the usage so far; the run summary is still there', async () => {
    const create = vi.fn().mockResolvedValueOnce(toolUse(['list_findings', {}])).mockRejectedValueOnce(Object.assign(new Error('overloaded'), { status: 529 }));
    const r = await runDebrief({ client: { messages: { create } }, record: record(), pseudonym: 'T-test' });
    expect(r).toMatchObject({ ok: false, turns: 2, errors: ['The API request failed: overloaded'], usage: { input: 1000, output: 200 } });
    expect(r.error.status).toBe(529);
    expect(runSummary(r)).toMatch(/^model claude-opus-5-5 · 2 requests · retry: no · input 1000 tokens/);
  });
  it('the summary at the end of every run: model, requests, retry, tokens, estimated cost', async () => {
    const bad = good(); bad.summary = 'Score 2.';
    const r = await run(client({ ...text(bad), model: 'claude-opus-5-5' }, { ...msg([{ type: 'text', text: JSON.stringify(good()) }], 'end_turn', { input_tokens: 500, cache_read_input_tokens: 4000, cache_creation_input_tokens: 0, output_tokens: 600 }), model: 'claude-opus-5-5-x' }));
    expect(runSummary(r)).toBe('model claude-opus-5-5 (responses from claude-opus-5-5-x) · 2 requests · retry: yes (2 answers) · input 5500 tokens (4000 cache read, 0 cache write), output 800 tokens · estimated cost US$0.0228 at claude-opus-5-5 list prices');
  });
});

describe('pseudonym and where the key may be', () => {
  it('the same trainee gets the same id whatever the case and spacing; another salt, another id; no salt, no id', () => {
    const salt = 'a'.repeat(64);
    expect(pseudonymOf('Ana Pop', salt)).toMatch(/^T-[0-9a-f]{8}$/);
    expect(pseudonymOf('  ANA   pop ', salt)).toBe(pseudonymOf('Ana Pop', salt));
    expect(pseudonymOf('Ana Pop', 'b'.repeat(64))).not.toBe(pseudonymOf('Ana Pop', salt));
    expect(pseudonymOf('Ion Rusu', salt)).not.toBe(pseudonymOf('Ana Pop', salt));
    expect(pseudonymOf('', salt)).toBe('T-unnamed');
    expect(() => pseudonymOf('Ana Pop')).toThrow(/needs a salt/); // never a public default
  });
  it('salt from DEBRIEF_SALT: used as it is, and no file is written', () => {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'salt-')), SALT_FILE);
    expect(debriefSalt({ env: { DEBRIEF_SALT: ' my own salt ' }, file })).toEqual({ salt: 'my own salt', source: 'env' });
    expect(fs.existsSync(file)).toBe(false);
  });
  it('no DEBRIEF_SALT: a random salt is created in .debrief-salt on first run, readable by its owner only, and reused', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'salt-')), file = path.join(dir, SALT_FILE);
    const first = debriefSalt({ env: {}, file });
    expect(first.source).toBe('created');
    expect(first.salt).toMatch(/^[0-9a-f]{64}$/);
    expect(fs.statSync(file).mode & 0o777).toBe(0o600);
    expect(debriefSalt({ env: {}, file })).toEqual({ salt: first.salt, source: 'file' });
    expect(debriefSalt({ env: { DEBRIEF_SALT: '' }, file }).salt).toBe(first.salt); // empty counts as unset
    const other = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'salt-')), SALT_FILE);
    expect(debriefSalt({ env: {}, file: other }).salt).not.toBe(first.salt); // random, not a default
  });
  it('a salt file that is not a salt stops the run; it is not replaced', () => {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'salt-')), SALT_FILE);
    fs.writeFileSync(file, 'hello\n');
    expect(() => debriefSalt({ env: {}, file })).toThrow(/does not hold a salt/);
    expect(fs.readFileSync(file, 'utf8')).toBe('hello\n');
  });
  it('.debrief-salt is gitignored', () => {
    expect(read('.gitignore').split('\n')).toContain('.debrief-salt');
  });
  it('nothing under src/ uses the API or a key; the SDK is only in the CLI, which reads ANTHROPIC_API_KEY', () => {
    for (const f of fs.readdirSync(new URL('../../src/', import.meta.url), { recursive: true }).filter(f => /\.js$/.test(f))) {
      const s = read(`src/${f}`);
      expect(s, f).not.toMatch(/@anthropic-ai\/sdk|ANTHROPIC_API_KEY|sk-ant-/);
    }
    expect(read('scripts/debrief-lib.mjs')).not.toMatch(/@anthropic-ai\/sdk|sk-ant-/);
    expect(read('scripts/debrief.mjs')).toMatch(/import Anthropic from '@anthropic-ai\/sdk'/);
    expect(read('scripts/debrief.mjs')).not.toMatch(/sk-ant-/);
    expect(read('package.json')).toMatch(/"debrief": "node scripts\/debrief\.mjs"/);
  });
});
