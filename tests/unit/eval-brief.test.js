import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import RO from '../../data/RO/index.js';
import { loadCountry } from '../../src/country.js';
import { exerciseBrief } from '../../src/exercise.js';
import { buildLocalScenario, exportScenario, validateScenarioFile } from '../../src/scenario.js';
import { briefContext } from '../../src/brief-tools.js';
import { BRIEF_GENERATED, expectedFromBrief, briefRuleOf, scoreBriefRun, briefTotals, buildBriefRun, briefSummaryTable, renderBriefReport } from '../../scripts/eval-brief-lib.mjs';
import { reportName, updateBlock } from '../../scripts/eval-lib.mjs';

// The evaluation of the exercise brief's AI narrative, without the network: the golden set
// (tests/eval/brief-golden/) and the scoring of canned answers.
const C = loadCountry(RO), countries = { RO: C };
const DIR = new URL('../eval/brief-golden/', import.meta.url);
const read = f => JSON.parse(fs.readFileSync(new URL(f, DIR), 'utf8'));
const NAMES = fs.readdirSync(DIR).filter(f => f.endsWith('.expected.json')).map(f => f.replace('.expected.json', '')).sort();
const golden = Object.fromEntries(NAMES.map(n => [n, { file: read(`${n}.json`), expected: read(`${n}.expected.json`), brief: exerciseBrief(read(`${n}.json`), countries).brief }]));
const narrative = b => {
  const c = briefContext(b), inj = JSON.parse(c.run('list_injects').content), peak = c.overview.peak;
  return {
    scenario: { text: `Traffic peaks at ${peak.time} (P1). ${inj.map(i => `${i.inject} at ${i.time} (${i.id}).`).join(' ')}`.slice(0, 890), evidence: ['P1', ...inj.map(i => i.id)] },
    instructor_notes: { text: `Watch the peak at ${peak.time} (P1).`, evidence: ['P1'] },
    expected_actions: { text: `Answer each inject in turn (${inj.map(i => i.id).join(', ')}).`, evidence: inj.map(i => i.id) }
  };
};
const result = (d, more = {}) => ({ ok: true, debrief: d, turns: 2, attempts: 1, retries: 0, shortens: 0, rejected: [], usage: { input: 1000, cacheWrite: 0, cacheRead: 0, output: 100 }, cost: 0.05, ...more });

describe('the brief golden set', () => {
  it('six scenario files: the library and the generated ones; each opens and gives a brief', () => {
    expect(NAMES).toEqual(['gen-bud-advanced', 'gen-kom2-foundational', 'ro-arges-foundational', 'ro-dinsi-weather', 'ro-knl-night-shift', 'ro-nerdi-coordination']);
    for (const n of NAMES) { expect(validateScenarioFile(golden[n].file, countries).ok, n).toBe(true); expect(golden[n].brief, n).toBeTruthy(); }
    expect(NAMES.filter(n => golden[n].expected.kind === 'library')).toEqual(fs.readdirSync(new URL('../../data/scenarios/', import.meta.url)).filter(f => f.endsWith('.json')).map(f => f.replace('.json', '')).sort());
  });
  it('the generated ones are reproduced exactly; every expected.json is in step with its brief', () => {
    for (const g of BRIEF_GENERATED) expect(exportScenario(buildLocalScenario(C, { sector: g.sector, difficulty: g.difficulty, duration: g.duration, seed: g.seed, objective: 'Sector routine, requests and conflicts in a busy sector.' }), 'RO'), g.name).toEqual(golden[g.name].file);
    for (const n of NAMES) {
      const e = golden[n].expected, fresh = expectedFromBrief(golden[n].brief, { kind: e.kind });
      expect([e.injects, e.conflicts, e.peak], n).toEqual([fresh.injects, fresh.conflicts, fresh.peak]);
      for (const id of e.mustMention) expect(briefContext(golden[n].brief).ids.has(id), `${n} ${id}`).toBe(true);
      expect(e.mustMention, n).toEqual(expect.arrayContaining([...golden[n].brief.injects.map((x, k) => `I${k + 1}`), 'P1']));
    }
    expect(golden['gen-bud-advanced'].brief.injects.length).toBeGreaterThanOrEqual(8); // a long, busy one
  });
});

describe('scoring a narrative', () => {
  const n = 'ro-dinsi-weather', { brief, expected } = golden[n];
  const score = r => scoreBriefRun({ name: n, brief, expected, result: r });
  it('a narrative from the brief: every inject and the peak, nothing invented', () => {
    expect(score(result(narrative(brief)))).toMatchObject({ status: 'accepted', recall: { expected: 5, mentioned: 5, missing: [] }, invented: [], wording: [] });
  });
  it('missing items, an invented inject or aircraft, "altitude"; rejections by rule', () => {
    const d = narrative(brief);
    d.scenario = { text: 'An emergency descent at the peak; THY9999 changes altitude (P1).', evidence: ['P1'] };
    d.expected_actions = { text: 'Answer the first inject (I1).', evidence: ['I1'] };
    const s = score(result(null, { ok: false, draft: d, errors: ['x'], rejected: [{ answer: 1, errors: ['Scenario description: the number 99 is not in the brief; use only the numbers you read.', 'Instructor notes: the text is 950 characters, 50 over the 900 limit.'], draft: d }] }));
    expect(s.status).toBe('rejected');
    expect(s.recall.missing).toEqual(['I2', 'I3', 'I4']);
    expect(s.invented.map(briefRuleOf)).toEqual(['invented inject', 'invented aircraft']);
    expect(s.wording.map(briefRuleOf)).toEqual(['wording']);
    expect(s.byRule).toEqual({ number: 1, length: 1 });
  });
  it('the rules, the totals, the report and the comparison table', () => {
    expect(['the time 07:13 is not in the brief', '"2 of 3" is not a count in the brief', 'cite at least one brief item', '"I9" is not an item of this brief', 'x: never "altitude".', 'The answer must be a JSON object.', 'odd'].map(briefRuleOf)).toEqual(['time', 'count', 'citation', 'evidence', 'wording', 'json', 'shape']);
    const records = [score(result(narrative(brief))), scoreBriefRun({ name: 'ro-arges-foundational', ...golden['ro-arges-foundational'], result: { skipped: 'the cost cap (US$3.00) would be passed' } })];
    expect(briefTotals(records)).toMatchObject({ records: 2, run: 1, skipped: 1, accepted: 1, recall: { expected: 5, mentioned: 5, pct: 100 }, invented: 0, wording: 0, cost: 0.05 });
    const run = buildBriefRun({ date: '2026-12-22T10:00:00.000Z', model: 'claude-opus-5-5', effort: 'medium', maxUsd: 3, code: 'abc1234', reps: [{ records, totals: briefTotals(records) }] });
    expect(briefSummaryTable([run])).toContain('| claude-opus-5-5 | 2026-12-22 | abc1234 | 1 | 1 of 2 | 1 | 100% (5/5) | 0 | 0 | 0 | 2 | US$0.0500 | US$0.0500 |');
    expect(renderBriefReport(run)).toContain('| ro-arges-foundational | library | skipped: the cost cap (US$3.00) would be passed |');
    expect(reportName(run, () => false, 'brief-report')).toBe('brief-report-claude-opus-5-5-2026-12-22');
    const doc = fs.readFileSync(new URL('../../docs/DEBRIEF-EVAL.md', import.meta.url), 'utf8');
    expect(() => updateBlock(doc, 'brief', briefSummaryTable([run]))).not.toThrow();
  });
});
