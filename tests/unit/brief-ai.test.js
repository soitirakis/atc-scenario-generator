import { describe, it, expect, vi } from 'vitest';
import fs from 'node:fs';
import RO from '../../data/RO/index.js';
import { loadCountry } from '../../src/country.js';
import { exerciseBrief } from '../../src/exercise.js';
import { exportScenario, validateScenarioFile, scenarioBasis, scenarioCore, SCHEMA_VERSION, buildLocalScenario } from '../../src/scenario.js';
import { briefContext, BRIEF_TOOLS, BRIEF_ID } from '../../src/brief-tools.js';
import { validateBriefDraft, BRIEF_SCHEMA, BRIEF_SECTIONS, BRIEF_LIMITS, INJECT_WORDS } from '../../src/brief-schema.js';
import { runBriefDraft, BRIEF_SYSTEM } from '../../src/brief-core.js';
import { reviewFromRun, decide, reviewLine, approvedOf, approvalLine, itemLabel, validateAiDebrief } from '../../src/ai-review.js';
import { isLengthError } from '../../src/debrief-schema.js';
import { buildDebriefPdf, buildBriefPdf, pdfText, TRAINING_MARK } from '../../src/pdf.js';
import { buildRecord, validateRecord } from '../../src/records.js';
import { Sim } from '../../src/sim.js';

// The AI draft of the exercise brief's narrative: the computed brief decides, Claude only writes prose,
// the instructor approves. No network: the client is a mock. The briefs are those of the library
// scenarios (data/scenarios/); a good draft is built from the brief's own items, as a real one must be.
const C = loadCountry(RO), countries = { RO: C };
const read = f => JSON.parse(fs.readFileSync(new URL(`../../${f}`, import.meta.url), 'utf8'));
const briefOf = f => exerciseBrief(read(`data/scenarios/${f}`), countries).brief;
const arges = briefOf('ro-arges-foundational.json');
const KEY = 'test-key-not-real-0001';

/** A narrative that passes: every inject, conflict and the peak, cited, in the brief's own words and times. */
function goodDraft(b) {
  const c = briefContext(b), inj = JSON.parse(c.run('list_injects').content), con = JSON.parse(c.run('list_conflicts').content), peak = c.overview.peak;
  return {
    scenario: { text: `Traffic builds to the peak at ${peak.time} (P1). ${inj.map(i => `${i.inject} at ${i.time} (${i.id}).`).join(' ')}${con.length ? ` STCA on ${con[0].aircraft} (${con[0].id}).` : ''}`, evidence: ['P1', ...inj.map(i => i.id), ...con.slice(0, 1).map(x => x.id)] },
    instructor_notes: { text: inj.map(i => `Watch ${i.aircraft} at ${i.time} (${i.id}).`).join(' ') + ` The busiest minute is ${peak.time} (P1).`, evidence: [...inj.map(i => i.id), 'P1'] },
    expected_actions: { text: inj.map(i => `At ${i.time} (${i.id}): ${i.expected_action}`).join(' '), evidence: inj.map(i => i.id) }
  };
}
const message = (content, stop = 'end_turn') => ({ id: 'm', type: 'message', role: 'assistant', model: 'claude-opus-5-5', content, stop_reason: stop, usage: { input_tokens: 4000, output_tokens: 600, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } });
const WINANSI = { '\x95': '•', '\x96': '–', '\x97': '—', '\x92': '’' };
const textOf = out => [...out.matchAll(/\(((?:\\.|[^\\)])*)\) Tj/g)].map(m => m[1].replace(/\\(.)/g, '$1').replace(/[\x80-\x9f]/g, c => WINANSI[c] || c)).join(' ');

describe('what Claude may read: the computed brief, with ids', () => {
  const c = briefContext(arges);
  it('every inject, conflict, the peak, every objective and warning has an id; the tools give them', () => {
    expect([...c.ids]).toEqual(['I1', 'I2', 'I3', 'K1', 'P1', 'O1', 'O2']);
    expect(c.overview.injects.map(i => [i.id, i.time, i.inject, i.aircraft])).toEqual(arges.injects.map((i, k) => [`I${k + 1}`, `${String(i.min).padStart(2, '0')}:00`, i.label, i.target]));
    expect(c.overview.peak).toEqual({ id: 'P1', time: `${String(arges.peak.min).padStart(2, '0')}:00`, flights: arges.peak.count });
    expect(BRIEF_TOOLS.map(t => t.name)).toEqual(['list_injects', 'list_conflicts', 'get_traffic_profile', 'list_objectives', 'list_competencies', 'list_warnings']);
    for (const t of BRIEF_TOOLS) expect(c.run(t.name).ok, t.name).toBe(true);
    expect(c.run('nope')).toMatchObject({ ok: false });
    expect(JSON.parse(c.run('list_conflicts').content)[0]).toMatchObject({ id: 'K1', aircraft: arges.conflicts.stca[0].pair.join(' / ') });
    expect([...c.injectTypes].sort()).toEqual(['CLIMB_REQUEST', 'LEVEL_BUST']);
    for (const i of arges.injects) expect(c.callsigns.has(i.target), i.target).toBe(true);
  });
  it('what a brief may lack: a band, an inject\'s aircraft, a conflict\'s times; a warning gets an id', () => {
    const b = { ...arges, band: null, injects: [{ ...arges.injects[0], target: null }, ...arges.injects.slice(1)], conflicts: { ...arges.conflicts, stca: [{ pair: ['AAA1', 'BBB2'], pred: null, los: null, builtIn: false }] }, warnings: [{ code: 'no-aircraft', text: 'x' }],
      competencies: [{ name: 'Situational Awareness', types: ['NOT_IN_BRIEF'], observed: true }] };
    const c = briefContext(b);
    expect(c.overview.exercise.levels).toBe('all levels');
    expect(c.overview.injects[0].aircraft).toBe('none: nothing to act on in the run');
    expect(JSON.parse(c.run('list_conflicts').content)[0]).toMatchObject({ stca_predicted: null, separation_lost_if_not_solved: null });
    expect(JSON.parse(c.run('list_warnings', undefined).content)).toEqual([{ id: 'W1', text: 'x' }]);
    expect(JSON.parse(c.run('list_competencies').content)[0].inject_types).toEqual(['NOT_IN_BRIEF']);
    expect(c.ids.has('W1')).toBe(true);
  });
  it('the ids a text names: injects, conflicts, the peak, objectives, warnings; not callsigns or levels', () => {
    expect('I1 and K2, P1, O3, W1; not WZZ129, FL350, KLM1234 or PGT303.'.match(BRIEF_ID)).toEqual(['I1', 'K2', 'P1', 'O3', 'W1']);
  });
});

describe('the checks a narrative must pass', () => {
  const c = briefContext(arges), good = goodDraft(arges);
  const errs = (k, text, evidence = good[k].evidence) => validateBriefDraft({ ...good, [k]: { text, evidence } }, c).errors || [];
  it('a narrative from the brief\'s own items passes', () => {
    expect(validateBriefDraft(good, c)).toEqual({ ok: true });
    for (const f of ['ro-dinsi-weather.json', 'ro-nerdi-coordination.json']) { const b = briefOf(f); const d = goodDraft(b); for (const k of BRIEF_SECTIONS) d[k].text = d[k].text.slice(0, 880); expect(validateBriefDraft({ ...d, expected_actions: { text: d.expected_actions.text.replace(/\(I\d+\)[^(]*$/, ''), evidence: d.expected_actions.evidence } }, briefContext(b)).ok, f).toBe(true); }
  });
  it('every section cites brief items, and every id in its text; ids must exist', () => {
    expect(errs('scenario', 'Traffic builds.', [])).toEqual(['Scenario description: cite at least one brief item (an inject I…, a conflict K…, the peak P1, an objective O… or a warning W…).']);
    expect(errs('scenario', 'Traffic builds (P1).', ['P1', 'I9'])).toEqual(['Scenario description: "I9" is not an item of this brief.']);
    expect(errs('instructor_notes', 'Watch the peak (P1) and K1.', ['P1'])).toEqual(['Instructor notes: K1 is named in the text but not in its evidence; cite every item you name.']);
  });
  it('numbers and times only from the brief', () => {
    expect(errs('scenario', 'Traffic builds to 99 flights at the peak (P1).')).toEqual(['Scenario description: the number 99 is not in the brief; use only the numbers you read.']);
    expect(errs('scenario', 'The peak is at 07:13 (P1).')).toEqual(['Scenario description: the time 07:13 is not in the brief; use only the times you read.']);
    expect(errs('scenario', '2 of 3 injects come early (P1).')).toEqual(['Scenario description: "2 of 3" is not a count in the brief.']);
  });
  it('flight levels as levels: never "altitude"', () => {
    expect(errs('expected_actions', 'Re-clear the altitude of the aircraft at the peak (P1).', ['P1'])).toEqual(['Expected trainee actions: "altitude": these are flight levels; write "level", "level change", "climb" or "descend", never "altitude".']);
  });
  it('no invented inject, conflict or aircraft', () => {
    expect(errs('scenario', 'An emergency descent comes at the peak (P1).', ['P1'])).toEqual(['Scenario description: "emergenc" names an inject this brief does not have; write only about the injects, conflicts and traffic it lists.']);
    expect(errs('scenario', 'A CB cell builds at the peak (P1).', ['P1'])).toEqual(['Scenario description: "CB" names an inject this brief does not have; write only about the injects, conflicts and traffic it lists.']);
    expect(errs('scenario', 'THY9999 conflicts with traffic at the peak (P1).', ['P1'])).toEqual(['Scenario description: THY9999 is not an aircraft of this brief\'s injects or conflicts.']);
    // a level bust's "deviation from the cleared level" is not a CB cell
    expect(errs('instructor_notes', `Watch for a deviation from the cleared level at ${good.instructor_notes.text.match(/\d\d:00/)[0]} (I2).`, ['I2'])).toEqual([]);
    expect(INJECT_WORDS.every(w => w.re instanceof RegExp && w.types.length)).toBe(true);
  });
  it('too long: rejected for length only, so the agent asks to shorten', () => {
    const e = errs('scenario', `${'Traffic builds. '.repeat(70)}(P1)`);
    expect(e).toEqual([`Scenario description: the text is ${'Traffic builds. '.repeat(70).length + 4} characters, ${'Traffic builds. '.repeat(70).length + 4 - BRIEF_LIMITS.textChars} over the ${BRIEF_LIMITS.textChars} limit.`]);
    expect(isLengthError(e[0])).toBe(true);
  });
  it('the shape: the three sections, nothing else', () => {
    expect(validateBriefDraft([], c)).toEqual({ ok: false, errors: ['The answer must be a JSON object.'] });
    expect(validateBriefDraft({ ...good, extra: { text: 'x', evidence: [] } }, c).errors).toEqual(['Unknown section extra: the sections are scenario, instructor_notes, expected_actions.']);
    expect(validateBriefDraft({ ...good, scenario: 'x' }, c).errors).toEqual(['Scenario description: needs { text, evidence: [ids] }.']);
    expect(Object.keys(BRIEF_SCHEMA.properties)).toEqual(BRIEF_SECTIONS);
  });
});

describe('the agent: the shared loop over the brief\'s tools', () => {
  it('a tool round, then a narrative that passes; the request is the brief\'s, not the debrief\'s', async () => {
    const create = vi.fn().mockResolvedValueOnce(message([{ type: 'tool_use', id: 't', name: 'list_injects', input: {} }], 'tool_use')).mockResolvedValueOnce(message([{ type: 'text', text: JSON.stringify(goodDraft(arges)) }]));
    const r = await runBriefDraft({ client: { messages: { create } }, brief: arges });
    expect(r).toMatchObject({ ok: true, turns: 2, attempts: 1, model: 'claude-opus-5-5' });
    const p = create.mock.calls[0][0];
    expect(p).toMatchObject({ system: BRIEF_SYSTEM, tools: BRIEF_TOOLS, output_config: { effort: 'medium', format: { schema: BRIEF_SCHEMA } } });
    expect(p.messages[0].content).toMatch(/^Exercise brief overview \(JSON\):/);
    expect(create.mock.calls[1][0].messages[2].content[0]).toMatchObject({ type: 'tool_result', tool_use_id: 't' });
  });
  it('a rejected narrative gets one retry with the reasons, named a narrative; then none', async () => {
    const bad = { ...goodDraft(arges), scenario: { text: 'An emergency comes (P1).', evidence: ['P1'] } };
    const create = vi.fn().mockResolvedValue(message([{ type: 'text', text: JSON.stringify(bad) }]));
    const r = await runBriefDraft({ client: { messages: { create } }, brief: arges });
    expect(r).toMatchObject({ ok: false, attempts: 2 });
    expect(create.mock.calls[1][0].messages.at(-1).content).toMatch(/^Your narrative was rejected:\n- Scenario description: "emergenc" names an inject/);
  });
  it('the prompt: from the brief only, cite ids, each inject and the peak, levels not altitudes', () => {
    for (const s of ['The brief decides what happens', 'Never add an inject, a conflict, an aircraft or an objective', 'Mention each inject at least once across the sections, and the peak', 'never "altitude"']) expect(BRIEF_SYSTEM).toContain(s);
  });
});

describe('the review, the scenario file and the brief PDF', () => {
  const run = { ok: true, debrief: goodDraft(arges), turns: 2, attempts: 1, usage: { input: 1, cacheWrite: 0, cacheRead: 0, output: 1 }, cost: 0.03 };
  const file = read('data/scenarios/ro-arges-foundational.json'), basis = scenarioBasis(validateScenarioFile(file, countries).scenario && exportScenario(validateScenarioFile(file, countries).scenario, 'RO'));
  const review = () => reviewFromRun(run, { model: 'claude-opus-5-5', date: '2026-12-22T10:00:00.000Z', basis });
  it('one item per section, pending, as in the debrief: decisions, edit history, counter', () => {
    let r = review();
    expect(r.items.map(x => [x.id, itemLabel(x), x.status])).toEqual([['scenario', 'Scenario description', 'pending'], ['instructor_notes', 'Instructor notes', 'pending'], ['expected_actions', 'Expected trainee actions', 'pending']]);
    expect(r.basis).toBe(basis);
    r = decide(r, 'scenario', 'accept');
    r = decide(decide(r, 'instructor_notes', 'edit', { text: 'My notes.' }), 'instructor_notes', 'edit', { text: 'My notes, again.' });
    expect(reviewLine(r)).toBe('3 items: 1 accepted, 1 edited, 0 deleted, 1 pending · 2 edits on 1 item');
    r = decide(r, 'expected_actions', 'delete');
    expect(approvalLine(r)).toBe('AI draft: 3 items, 1 accepted as written, 1 edited (2 edits), 1 deleted');
    expect(approvedOf(r).items.map(x => [x.label, x.edited])).toEqual([['Scenario description', false], ['Instructor notes', true]]);
    expect(validateAiDebrief(r)).toEqual([]);
  });
  it('saved with the scenario file (version 2), never the key; version 1 files open with none; every library file still validates', () => {
    expect(SCHEMA_VERSION).toBe(2);
    for (const f of fs.readdirSync(new URL('../../data/scenarios/', import.meta.url)).filter(f => f.endsWith('.json'))) {
      const v = validateScenarioFile(read(`data/scenarios/${f}`), countries);
      expect(v.ok, f).toBe(true);
      expect(v.scenario.aiBrief, f).toBeNull();
    }
    const scn = { ...validateScenarioFile(file, countries).scenario, aiBrief: decide(review(), 'scenario', 'accept') };
    const out = JSON.parse(JSON.stringify(exportScenario(scn, 'RO')));
    expect(out).toMatchObject({ schemaVersion: 2, aiBrief: { model: 'claude-opus-5-5', basis } });
    expect(JSON.stringify(out)).not.toContain(KEY);
    const back = validateScenarioFile(out, countries);
    expect(back.ok).toBe(true);
    expect(back.scenario.aiBrief).toEqual(out.aiBrief);
    expect(validateScenarioFile({ ...out, aiBrief: { ...out.aiBrief, apiKey: KEY } }, countries).errors).toEqual(['aiBrief: unknown field apiKey.']);
    expect(validateScenarioFile({ ...out, aiBriefPrevious: [{ ...out.aiBrief, key: KEY }] }, countries).errors).toEqual(['aiBriefPrevious 1: unknown field key.']);
  });
  it('earlier drafts travel with the file; a version 2 file without a narrative field opens with none', () => {
    const scn = { ...validateScenarioFile(file, countries).scenario, aiBrief: review(), aiBriefPrevious: [review()] };
    const out = JSON.parse(JSON.stringify(exportScenario(scn, 'RO')));
    expect(out.aiBriefPrevious).toHaveLength(1);
    expect(validateScenarioFile(out, countries).scenario.aiBriefPrevious).toHaveLength(1);
    const { aiBrief, aiBriefPrevious, ...bare } = out;
    expect(validateScenarioFile(bare, countries).scenario).toMatchObject({ aiBrief: null });
    expect(validateScenarioFile(bare, countries).scenario).not.toHaveProperty('aiBriefPrevious');
    expect(exportScenario({ ...scn, aiBriefPrevious: [] }, 'RO')).not.toHaveProperty('aiBriefPrevious');
  });
  it('the basis: a hash of the scenario without its narrative, so a decision changes nothing and an edit to the scenario does', () => {
    const scn = validateScenarioFile(file, countries).scenario, f0 = exportScenario(scn, 'RO');
    expect(scenarioBasis(exportScenario({ ...scn, aiBrief: review() }, 'RO'))).toBe(scenarioBasis(f0));
    expect(scenarioBasis({ ...f0, seed: f0.seed + 1 })).not.toBe(scenarioBasis(f0));
    expect(scenarioCore({ ...f0, aiBrief: review(), aiBriefPrevious: [review()] })).toEqual(scenarioCore(f0));
    expect(scenarioCore(f0)).not.toHaveProperty('aiBrief');
  });
  it('the brief PDF: the approved sections only, under the same heading; left out when the scenario has changed', () => {
    const r = decide(decide(decide(review(), 'scenario', 'accept'), 'instructor_notes', 'edit', { text: 'Watch the peak and both injects.' }), 'expected_actions', 'delete');
    const t = textOf(buildBriefPdf(arges, { compress: false, ai: r }).output());
    for (const s of ['AI-drafted, approved by instructor', 'AI draft: 3 items, 1 accepted as written, 1 edited (1 edit), 1 deleted.', 'Scenario description', 'Instructor notes · edited by instructor', 'Watch the peak and both injects.', 'The instructor reviewed each section']) expect(t, s).toContain(pdfText(s));
    expect(t).not.toContain(pdfText(goodDraft(arges).expected_actions.text.slice(0, 40)));
    expect(t.indexOf(pdfText('AI-drafted, approved by instructor'))).toBeLessThan(t.indexOf('Warnings'));
    expect(t.split(TRAINING_MARK).length - 1).toBeGreaterThanOrEqual(2);
    const stale = textOf(buildBriefPdf(arges, { compress: false, ai: r, aiStale: true }).output());
    expect(stale).toContain(pdfText('The AI-drafted narrative is left out: it was drafted for an earlier version of this scenario. Draft it again in the app.'));
    expect(stale).not.toContain(pdfText('Watch the peak and both injects.'));
    expect(textOf(buildBriefPdf(arges, { compress: false }).output())).not.toContain(pdfText('AI-drafted, approved by instructor'));
  });
  it('a session record embeds the scenario file with its narrative, and still validates', () => {
    const scn = { ...buildLocalScenario(C, { sector: 'ARG', difficulty: 'foundational', duration: 20, seed: 4127, objective: 'x' }), aiBrief: review() };
    const sim = new Sim(C); sim.load(scn);
    for (let k = 0; k < 60; k++) sim.step();
    const rec = JSON.parse(JSON.stringify(buildRecord(sim, { country: 'RO', trainee: '' })));
    expect(rec.scenario.aiBrief.items).toHaveLength(3);
    expect(validateRecord(rec, countries).ok).toBe(true);
    expect(JSON.stringify(buildDebriefPdf(rec, { compress: false }).output())).not.toContain(pdfText('Expected trainee actions')); // the debrief PDF is not the brief's
  });
});
