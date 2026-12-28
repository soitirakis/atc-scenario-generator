import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import RO from '../../data/RO/index.js';
import { loadCountry } from '../../src/country.js';
import { Sim } from '../../src/sim.js';
import { buildLocalScenario } from '../../src/scenario.js';
import { buildRecord, validateRecord, SCHEMA_VERSION } from '../../src/records.js';
import { findingsOf } from '../../src/findings.js';
import { regradeRecord, gradingNote, ENGINE_CHANGES } from '../../src/regrade.js';
import { debriefContext } from '../../src/debrief-tools.js';
import { gradingLines, SYSTEM } from '../../scripts/debrief-lib.mjs';

// Re-grading saved records with the current rules (src/regrade.js), on the golden records of the AI
// debrief eval: busy2.json (version 3) was saved before #53 and #54, easy.json (version 3) too, los.json
// (version 4) after #53 but maybe before #54, #57 and #58.
const read = n => JSON.parse(fs.readFileSync(new URL(`../eval/golden/${n}.json`, import.meta.url), 'utf8'));
const C = loadCountry(RO), countries = { RO: C };
const result = (g, id) => g.record.injects.find(i => i.id === id).result;

describe('busy2.json: re-graded with the current rules', () => {
  const rec = read('busy2'), g = regradeRecord(rec);
  it('DLH753\'s level request, cleared to FL380 14 s after it (C53), is answered: met (#54)', () => {
    expect(rec.injects[2].result).toMatchObject({ state: 'not met', reason: 'not answered within 60 s' }); // as stored
    expect(result(g, 'I3')).toEqual({ state: 'met', t: 14, reason: 'answered after 14 s (climb FL380)' });
    expect(g.regraded.find(x => x.id === 'I3')).toMatchObject({ pr: 54, stored: { state: 'not met' }, current: { state: 'met' } });
  });
  it('THY1667\'s level bust, 7 s after its transfer, is not graded (#53: not on the frequency)', () => {
    expect(result(g, 'I2')).toBeNull();
    expect(g.regraded.find(x => x.id === 'I2')).toMatchObject({ pr: 53, reason: 'THY1667 was not on your frequency (transferred at 09:53, before the inject fired at 10:00)' });
  });
  it('the CB cell cannot be checked from the record: kept, and said to come from an older engine (#54, #58)', () => {
    expect(result(g, 'I1')).toEqual(rec.injects[0].result);
    expect(g.olderEngine).toEqual([{ id: 'I1', type: 'WEATHER_CELL', target: 'RYR413', prs: [54, 58] }]);
  });
  it('so its findings lose the two that rested on the old grading; the others keep their ids', () => {
    const before = findingsOf(rec).map(f => `${f.id} ${f.text}`), after = findingsOf(g.record).map(f => `${f.id} ${f.text}`);
    expect(before).toHaveLength(11);
    expect(after).toEqual(before.slice(0, 9));
    expect(before.slice(9)).toEqual(['F10 Level bust: not re-cleared within 60 s.', 'F11 Level request: not answered within 60 s.']);
  });
  it('the record itself is not changed', () => {
    expect(rec).toEqual(read('busy2'));
  });
});

describe('what the model and the instructor are told', () => {
  const rec = read('busy2'), c = debriefContext(rec, { pseudonym: 'T-x' }), stored = debriefContext(rec, { pseudonym: 'T-x', regrade: false });
  it('the overview: which results were judged again and which come from the older engine', () => {
    expect(c.overview.grading.record_version).toBe(3);
    expect(c.overview.grading.regraded).toEqual([
      expect.stringMatching(/^I2 Level bust · THY1667: stored not met \(not re-cleared within 60 s\); with the current rules not graded \(THY1667 was not on your frequency/),
      expect.stringMatching(/^I3 Level request · DLH753: stored not met \(not answered within 60 s\); with the current rules met \(answered after 14 s \(climb FL380\)\) \(#54: /)
    ]);
    expect(c.overview.grading.older_engine).toEqual([expect.stringMatching(/^I1 CB cell and deviations · RYR413: graded by the engine that saved this record \(version 3\)/)]);
    expect(c.overview.injects.map(i => i.result)).toEqual(['not met', null, 'met']);
  });
  it('get_grading gives the current result and the stored one; list_findings marks a finding on an older result', () => {
    expect(JSON.parse(c.run('get_grading', { inject: 'I3' }).content)).toMatchObject({ result: { state: 'met', t: 14 }, stored_result: { state: 'not met' }, regraded: expect.stringMatching(/^I3 /) });
    const f = JSON.parse(c.run('list_findings', {}).content);
    expect(f.map(x => x.id)).toEqual(['F1', 'F2', 'F3', 'F4', 'F5', 'F6', 'F7', 'F8', 'F9']);
    expect(f.filter(x => x.older_engine).map(x => x.id)).toEqual(['F8']); // the CB cell
  });
  it('a debrief citing F11 (the old request finding) is rejected: it is not a finding any more', () => {
    expect(c.findingIds.has('F11')).toBe(false);
    expect(stored.findingIds.has('F11')).toBe(true); // regrade: false, as the eval reads runs made before
    expect(stored.overview.grading).toBeUndefined();
  });
  it('the prompt says so, and the instructor gets the same lines on the command line and in the output', () => {
    expect(SYSTEM).toContain('do not mention re-grading, older engines or record versions in the summary, observations, strengths or focus items, and never present a stored result that was judged again as the current one.');
    const lines = gradingLines(gradingNote(regradeRecord(rec)));
    expect(lines[0]).toBe('Saved as version 3: re-graded with the current rules, and the debrief uses these results:');
    expect(lines.filter(l => l.startsWith('  '))).toHaveLength(3);
    expect(lines).toContain('Graded by an older engine (record version 3) and not checkable from the record (the draft does not repeat this):');
  });
});

describe('other records', () => {
  it('easy.json: both injects fired on aircraft already transferred, so neither is graded now (#53)', () => {
    const g = regradeRecord(read('easy'));
    expect(g.regraded.map(x => [x.id, x.pr, x.current])).toEqual([['I2', 53, null], ['I3', 53, null]]);
    expect(findingsOf(g.record)).toHaveLength(8);
  });
  it('los.json (version 4): nothing to re-grade; the CB cell may predate #54 and #58', () => {
    const g = regradeRecord(read('los'));
    expect(g.version).toBe(4);
    expect(g.regraded).toEqual([]);
    expect(g.olderEngine.map(x => [x.id, x.prs])).toEqual([['I1', [54, 58]]]);
  });
  it('busy.json: a result still pending at the end is not graded now (#57)', () => {
    const g = regradeRecord(read('busy'));
    expect(g.regraded).toEqual([expect.objectContaining({ id: 'I3', pr: 57, current: null, reason: expect.stringMatching(/^the session ended \d+ s after it fired/) })]);
  });
  it('a record saved now is graded by the current engine: nothing re-graded, nothing flagged', () => {
    const sim = new Sim(C);
    sim.load(buildLocalScenario(C, { sector: 'ARG', difficulty: 'intermediate', duration: 20, seed: 4127, objective: 'x' }));
    while (!sim.ended) { for (const a of sim.ac) { if (a.ctl === 'pend') sim.assume(a.id); if (a.req && !sim.freqBusy()) sim.answer(a.id, true); } sim.step(); }
    const rec = JSON.parse(JSON.stringify(buildRecord(sim, { country: 'RO', trainee: '' })));
    const g = regradeRecord(rec);
    expect([g.version, g.regraded, g.olderEngine]).toEqual([SCHEMA_VERSION, [], []]);
    expect(g.record.injects).toEqual(rec.injects);
    for (const n of ['gen-routine-ner', 'gen-requests-ner', 'gen-late-lom', 'gen-stca-arg']) expect(regradeRecord(read(n)).regraded, n).toEqual([]);
  });
  it('the version a record was saved as survives being stored upgraded (Import keeps the upgraded record)', () => {
    const v = validateRecord(read('busy2'), countries);
    expect(v.record).toMatchObject({ schemaVersion: SCHEMA_VERSION, savedVersion: 3 });
    expect(regradeRecord(v.record).version).toBe(3);
    expect(regradeRecord(validateRecord(v.record, countries).record).regraded).toHaveLength(2);
  });
  it('ENGINE_CHANGES: every change names a PR, the last record version that may predate it, and the inject types it affects', () => {
    for (const c of ENGINE_CHANGES) expect(c.pr > 0 && c.upTo >= 3 && c.upTo < 5 && c.types.length > 0 && c.text.length > 20, `#${c.pr}`).toBe(true);
  });
});
