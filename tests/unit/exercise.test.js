import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import RO from '../../data/RO/index.js';
import { LIBRARY } from '../../data/scenarios/index.js';
import { loadCountry } from '../../src/country.js';
import { Sim, TYPES, GRADING } from '../../src/sim.js';
import { validateScenarioFile } from '../../src/scenario.js';
import { exerciseBrief, briefOf, runExercise, assumeAll, briefFileName, EXERCISE, COMPETENCIES, COMPETENCY_NAMES, ACTIONS, NOT_OBSERVED } from '../../src/exercise.js';
import { buildBriefPdf, pdfText } from '../../src/pdf.js';

// The fixture scenario (tests/fixtures/exercise-scenario.json, ARGES, 20 min) with a hand-written
// trace (tests/fixtures/exercise-trace.json), so every number below can be worked out by hand.
// Seven flights, each in the sector over a span of minutes (with an expected vertical movement over part of it):
//
//   ROT311 0-8              TAR822 0-16 (1-3)       WZZ135 2-11 (4-6)       AUA712 3-14
//   LOT604 4-10 (8-9)       THY408 6-18 (15-16)     RYR925 7-8 (8)
//
//   minute     0 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16 17 18 19
//   in sector  2 2 3 4 5 5 6 7 7 5  5  4  3  3  3  2  2  1  1  0
//   vertical   0 1 1 1 1 1 1 0 2 1  0  0  0  0  0  1  1  0  0  0
//
// Peak: 7 flights, first reached at minute 7 (minute 8 has 7 too; the first one counts).
// Minute 8: 2 of 7 with an expected vertical movement, share 2/7.
// Injects: 03:00 level request (AUA712), 05:00 level bust (WZZ135), 12:00 CB cell (TAR822),
// 16:00 exit level coordination (found nothing). Near the peak (|min - 7| <= 5): 3, 5 and 12, not 16.
// STCA: AUA712 / TAR822, a built-in conflict, predicted at 200 s, separation lost at 380 s;
// LOT604 / THY408 predicted at 520 s, never lost.
// Warnings, in order:
//   1. 16:00 coordination: nothing to act on (the trace says so; in a real run it would find a flight)
//   2. 03:00 and 05:00 are 2 minutes apart (limit: 2 or less)
//   3. load limit 6 (set in the test): minutes 7 and 8 have 7 flights; the default 12 gives none
// Hint: the word "Emergency" in the criterion "Emergency acknowledged within 30 s", with no
// emergency inject. The objective's "Weather" and "level bust" have their injects, so no hint.
// Competencies, in COMPETENCY_NAMES order, from COMPETENCIES for the four inject types:
//   Situational Awareness: level bust            Traffic & Capacity Management: level request, coordination
//   Separation & Conflict Resolution: level request, level bust, CB cell
//   Communication: none                          Coordination: coordination
//   Management of Non-routine Situations: CB cell    Problem Solving & Decision Making: CB cell
//   Workload Management: level request, CB cell  Teamwork, Self-Management & Continuous Development: not observed
const read = f => JSON.parse(fs.readFileSync(new URL(`../fixtures/${f}`, import.meta.url), 'utf8'));
const file = read('exercise-scenario.json'), trace = read('exercise-trace.json');
const countries = { RO: loadCountry(RO) };
const scenario = validateScenarioFile(file, countries).scenario;
const meta = { country: 'RO', countryName: 'Romania', sectorName: 'ARGES', band: null };
const brief = (o = {}) => briefOf(scenario, trace, meta, o);
const LONG_SIM_MS = 60_000;

describe('settings and maps', () => {
  it('EXERCISE has the load limit, the peak window, the inject gap and the objective words', () => {
    const { objectiveWords, ...numbers } = EXERCISE;
    expect(numbers).toEqual({ loadLimit: 12, peakWindowMin: 5, injectGapMin: 2 });
    expect(objectiveWords).toHaveLength(14);
  });
  it('the ten ICAO ATCO competency names, two of them not observed by the simulator', () => {
    expect(COMPETENCY_NAMES).toEqual([
      'Situational Awareness', 'Traffic & Capacity Management', 'Separation & Conflict Resolution', 'Communication', 'Coordination',
      'Management of Non-routine Situations', 'Problem Solving & Decision Making', 'Workload Management', 'Teamwork', 'Self-Management & Continuous Development'
    ]);
    expect(NOT_OBSERVED).toEqual(['Teamwork', 'Self-Management & Continuous Development']);
  });
  it('every inject type has competencies (from COMPETENCY_NAMES, none of them unobserved) and an expected action', () => {
    expect(Object.keys(COMPETENCIES).sort()).toEqual(Object.keys(TYPES).sort());
    expect(Object.keys(ACTIONS).sort()).toEqual(Object.keys(TYPES).sort());
    for (const [t, cs] of Object.entries(COMPETENCIES)) {
      expect(cs.length, t).toBeGreaterThan(0);
      for (const c of cs) {
        expect(COMPETENCY_NAMES, `${t}: ${c}`).toContain(c);
        expect(NOT_OBSERVED, `${t}: ${c}`).not.toContain(c);
      }
      expect(cs, t).toEqual(COMPETENCY_NAMES.filter(c => cs.includes(c))); // in framework order
    }
    for (const a of Object.values(ACTIONS)) expect(a).toMatch(/^[A-Z].*\.$/);
  });
  it('every observed competency is exercised by at least one inject type', () => {
    for (const c of COMPETENCY_NAMES.filter(c => !NOT_OBSERVED.includes(c))) expect(Object.values(COMPETENCIES).some(cs => cs.includes(c)), c).toBe(true);
  });
  it('objective words name real inject types', () => {
    for (const w of EXERCISE.objectiveWords) for (const t of w.types) expect(TYPES, t).toHaveProperty(t);
  });
  it('objective words: each finds the phrase it is for', () => {
    const phrases = { 'a level bust': 'catch a level bust', 'weather deviations': 'CB cells on the flow', 'a radio failure': 'squawk 7600', 'an emergency': 'emergency descent', 'a military area': 'military area activation', 'a short-notice area extension': 'short-notice extension', 'unplanned traffic': 'a pop-up flight', 'a level request': 'a climb request', 'a coordination': 'Every coordination answered within 60 s', 'a late transfer': 'flights that arrive without transfer', 'a readback error': 'catch the readback', 'similar callsigns': 'similar callsigns', 'COMLOSS and QRA': 'QRA scramble', 'an OAT formation': 'a non-RVSM formation' };
    expect(Object.keys(phrases).sort()).toEqual(EXERCISE.objectiveWords.map(w => w.what).sort());
    for (const w of EXERCISE.objectiveWords) expect(w.re.test(phrases[w.what]), w.what).toBe(true);
  });
  it('routine criteria match no objective word', () => {
    for (const c of ['No loss of separation (5 NM / 1000 ft)', 'Every flight assumed before entry and transferred at its agreed exit level', 'Every request answered within 60 s', 'Correct priority order: STCA before routine requests']) {
      expect(EXERCISE.objectiveWords.filter(w => w.re.test(c)).map(w => w.what), c).toEqual([]);
    }
  });
  it('the library scenarios\' objectives and criteria give no hint', () => {
    for (const l of LIBRARY) {
      const types = l.file.injects.map(i => i.type);
      for (const text of [l.file.objective, ...l.file.criteria]) {
        for (const w of EXERCISE.objectiveWords) if (w.re.test(text)) expect(w.types.some(t => types.includes(t)), `${l.id}: ${text}`).toBe(true);
      }
    }
  });
});

describe('brief from the fixture trace', () => {
  const b = brief();

  it('title, sector, duration, seed, objective and criteria from the scenario', () => {
    expect(b).toMatchObject({ title: file.title, country: 'RO', countryName: 'Romania', sector: 'ARG', sectorName: 'ARGES', band: null, difficulty: 'foundational', difficultyLabel: 'Foundational', duration: 20, seed: 2718, objective: file.objective, criteria: file.criteria });
  });
  it('traffic per minute: count, expected vertical movements, share', () => {
    expect(b.traffic.map(m => m.count)).toEqual([2, 2, 3, 4, 5, 5, 6, 7, 7, 5, 5, 4, 3, 3, 3, 2, 2, 1, 1, 0]);
    expect(b.traffic.map(m => m.vertical)).toEqual([0, 1, 1, 1, 1, 1, 1, 0, 2, 1, 0, 0, 0, 0, 0, 1, 1, 0, 0, 0]);
    expect(b.traffic[8].share).toBeCloseTo(2 / 7, 10);
    expect(b.traffic[19].share).toBe(0); // no flights: share 0, not NaN
    expect(b.flights).toBe(7);
  });
  it('the peak is the first minute with the most flights', () => {
    expect(b.peak).toMatchObject({ min: 7, count: 7 });
  });
  it('injects: time, aircraft, near the peak, objective, action and competencies', () => {
    expect(b.injects.map(i => [i.min, i.type, i.target, i.nearPeak])).toEqual([
      [3, 'CLIMB_REQUEST', 'AUA712', true], [5, 'LEVEL_BUST', 'WZZ135', true], [12, 'WEATHER_CELL', 'TAR822', true], [16, 'COORD_REQUEST', null, false]
    ]);
    for (const i of b.injects) {
      expect(i.objective).toBe(GRADING[i.type].text);
      expect(i.action).toBe(ACTIONS[i.type]);
      expect(i.competencies).toBe(COMPETENCIES[i.type]);
      expect(i.label).toBe(TYPES[i.type]);
    }
  });
  it('a smaller peak window moves the 03:00 and 12:00 injects out of it', () => {
    expect(brief({ peakWindowMin: 3 }).injects.map(i => i.nearPeak)).toEqual([false, true, false, false]);
  });
  it('built-in conflicts and STCA predictions with their times, earliest first', () => {
    expect(b.conflicts).toEqual({ planned: 1, placed: 1, stca: [
      { pair: ['AUA712', 'TAR822'], builtIn: true, pred: 200, los: 380 },
      { pair: ['LOT604', 'THY408'], builtIn: false, pred: 520, los: null }
    ] });
  });
  it('objectives covered, one per inject type, from GRADING', () => {
    expect(b.objectives).toEqual(['CLIMB_REQUEST', 'LEVEL_BUST', 'WEATHER_CELL', 'COORD_REQUEST'].map(t => ({ type: t, label: TYPES[t], text: GRADING[t].text, injects: 1 })));
  });
  it('all ten competencies, in COMPETENCY_NAMES order, with the inject types behind each', () => {
    expect(b.competencies).toEqual([
      { name: 'Situational Awareness', types: ['LEVEL_BUST'], observed: true },
      { name: 'Traffic & Capacity Management', types: ['CLIMB_REQUEST', 'COORD_REQUEST'], observed: true },
      { name: 'Separation & Conflict Resolution', types: ['CLIMB_REQUEST', 'LEVEL_BUST', 'WEATHER_CELL'], observed: true },
      { name: 'Communication', types: [], observed: true },
      { name: 'Coordination', types: ['COORD_REQUEST'], observed: true },
      { name: 'Management of Non-routine Situations', types: ['WEATHER_CELL'], observed: true },
      { name: 'Problem Solving & Decision Making', types: ['WEATHER_CELL'], observed: true },
      { name: 'Workload Management', types: ['CLIMB_REQUEST', 'WEATHER_CELL'], observed: true },
      { name: 'Teamwork', types: [], observed: false },
      { name: 'Self-Management & Continuous Development', types: [], observed: false }
    ]);
  });
  it('events timeline: injects, STCA, losses of separation and the peak, in time order', () => {
    expect(b.events.map(e => [e.t, e.kind])).toEqual([[180, 'inject'], [200, 'stca'], [300, 'inject'], [380, 'los'], [420, 'peak'], [520, 'stca'], [720, 'inject'], [960, 'inject']]);
    expect(b.events[1].text).toBe('STCA AUA712 / TAR822 (built-in conflict)');
    expect(b.events[3].text).toBe('Loss of separation AUA712 / TAR822 if not solved');
    expect(b.events[7].text).toBe('Exit level coordination, nothing to act on');
  });
  it('warnings at the default load limit: no aircraft, close injects', () => {
    expect(b.warnings).toEqual([
      { code: 'no-aircraft', text: '16:00 Exit level coordination: found nothing to act on in the run, so it is not graded.' },
      { code: 'close-injects', text: '03:00 Level request and 05:00 Level bust are 2 minutes apart.' }
    ]);
  });
  it('a hint, not a warning, for a criterion whose word asks for an inject the scenario lacks, with the matched word', () => {
    expect(b.hints).toEqual([{
      word: 'Emergency', in: 'Emergency acknowledged within 30 s', types: ['EMERGENCY_DESCENT'],
      text: '"Emergency" in "Emergency acknowledged within 30 s" suggests an emergency, but no inject gives one (Emergency descent (7700)).'
    }]);
  });
  it('a load limit of 6: minutes 7 and 8 are over it', () => {
    const w = brief({ loadLimit: 6 }).warnings.find(x => x.code === 'load');
    expect(w.text).toBe('2 minutes over the load limit of 6 flights (peak 7 at 07:00): 07:00, 08:00.');
    expect(brief({ loadLimit: 7 }).warnings.some(x => x.code === 'load')).toBe(false); // at the limit is not over it
  });
  it('an inject gap of 1 minute: the 03:00 and 05:00 injects are no longer flagged', () => {
    expect(brief({ injectGapMin: 1 }).warnings.some(x => x.code === 'close-injects')).toBe(false);
  });
  it('a type that answers an objective word clears it: a military area answered by an extension', () => {
    const s = { ...scenario, objective: 'Keep traffic out of the military area.', criteria: [] };
    const tr = { ...trace, injects: [{ min: 4, type: 'TSA_EXTENSION', at: 240, target: 'LRTRA104T', found: true }] };
    expect(briefOf(s, tr, meta).hints).toEqual([]);
    expect(briefOf(s, { ...trace, injects: [] }, meta).hints.map(h => h.word)).toEqual(['military area']);
  });
  it('the objective words come from the settings: a table without "emergency" gives no hint', () => {
    expect(brief({ objectiveWords: EXERCISE.objectiveWords.filter(w => w.what !== 'an emergency') }).hints).toEqual([]);
  });
  it('the hint shows the whole words the keyword matched', () => {
    const words = text => briefOf({ ...scenario, objective: text, criteria: [] }, { ...trace, injects: [] }, meta).hints.map(h => h.word);
    expect(words('Two emergencies at once.')).toEqual(['emergencies']);
    expect(words('A pop-up flight.')).toEqual(['pop-up']);
    expect(words('Coordination is answered late.')).toEqual(['Coordination is answered']);
  });
  it('the PDF file name', () => {
    expect(briefFileName(b)).toBe('brief-ro-arg-2718.pdf');
  });
});

describe('headless run of the fixture scenario', () => {
  it('builds a brief with no errors, and the same one twice', () => {
    const a = exerciseBrief(file, countries), b = exerciseBrief(file, countries);
    expect(a.ok).toBe(true);
    expect(a.brief).toEqual(b.brief);
    expect(a.brief.injects.map(i => [i.min, i.type])).toEqual(file.injects.map(i => [i.min, i.type]));
  });
  it('leaves the scenario it is given as it was', () => {
    const before = JSON.stringify(scenario);
    runExercise(countries.RO, scenario);
    expect(JSON.stringify(scenario)).toBe(before);
  });
  it('the assumes change no trajectory: ARGES with and without them, the same positions and levels every 10 s', () => {
    const lib = validateScenarioFile(LIBRARY[0].file, countries).scenario, a = new Sim(countries.RO), b = new Sim(countries.RO);
    a.load(structuredClone(lib)); b.load(structuredClone(lib));
    let assumed = 0;
    while (!a.ended) {
      assumeAll(a); a.step(); b.step();
      assumed = Math.max(assumed, a.ac.filter(x => x.ctl === 'ass').length - b.ac.filter(x => x.ctl === 'ass').length);
      if (a.t % 10 === 0) expect(a.ac.map(x => [x.cs, x.x, x.y, x.fl]), `t ${a.t}`).toEqual(b.ac.map(x => [x.cs, x.x, x.y, x.fl]));
    }
    expect(assumed).toBeGreaterThan(0); // and they did assume flights the other run left pending
    expect(a.clearances.every(c => c.text === 'assume' || c.by === 'system')).toBe(true); // no clearance given (the system entries: traffic assumed at the start)
  }, LONG_SIM_MS);
  it('a sector layer: the band is in the brief', () => {
    const r = exerciseBrief({ ...file, sector: 'KOM2', injects: [] }, countries);
    expect(r.brief).toMatchObject({ sector: 'KOM2', sectorName: countries.RO.sectors.KOM2.name, band: 'FL245-FL660' }); // KOMAN 2, as in the sector list
  });
  it('without names from the country, the sector code stands in', () => {
    expect(briefOf(scenario, trace)).toMatchObject({ country: null, countryName: null, sectorName: 'ARG', band: null });
  });
  it('a file that does not validate gives its errors', () => {
    expect(exerciseBrief({ ...file, sector: 'EAST' }, countries)).toEqual({ ok: false, errors: [expect.stringMatching(/^Unknown sector "EAST"/)] });
  });
});

describe('every scenario in the library', () => {
  for (const l of LIBRARY) it(`${l.id}: a brief with no errors, consistent with the run`, () => {
    const r = exerciseBrief(l.file, countries);
    expect(r.errors).toBeUndefined();
    const b = r.brief;
    expect(b.traffic).toHaveLength(l.file.duration);
    for (const m of b.traffic) expect(m.vertical).toBeLessThanOrEqual(m.count);
    expect(b.peak.count).toBe(Math.max(...b.traffic.map(m => m.count)));
    expect(b.peak.count).toBeGreaterThan(0);
    // every built-in conflict is placed and STCA predicts it (no controller solves it)
    expect(b.conflicts.placed).toBe(l.file.conflicts);
    const built = b.conflicts.stca.filter(c => c.builtIn);
    expect(built).toHaveLength(l.file.conflicts);
    for (const c of built) expect(c.pred).not.toBeNull();
    expect(b.injects.map(i => [i.min, i.type])).toEqual(l.file.injects.map(i => [i.min, i.type]));
    expect(b.objectives.map(o => o.type).sort()).toEqual([...new Set(l.file.injects.map(i => i.type))].sort());
    // with flights assumed, every inject finds what it acts on, as in a session (exit level coordination too)
    for (const i of b.injects) expect(i.target, `${i.min} ${i.type}`).not.toBeNull();
    expect(b.warnings).toEqual([]);
    expect(b.hints).toEqual([]);
  }, LONG_SIM_MS);
});

describe('PDF exercise brief', () => {
  const b = { ...brief({ loadLimit: 6 }), band: 'FL245-FL660' };
  const doc = buildBriefPdf(b, { compress: false }), out = doc.output(), pages = doc.getNumberOfPages();
  const textOf = s => [...s.matchAll(/\(((?:\\.|[^\\)])*)\) Tj/g)].map(m => m[1].replace(/\\(.)/g, '$1')).join(' ');
  const has = t => textOf(out).includes(pdfText(t).replace(/[^\x00-\x7f]/g, ''));

  it('every page marked as a training aid, with its page number', () => {
    expect(out.startsWith('%PDF-')).toBe(true);
    expect((out.match(/\(Training aid, not an official assessment\) Tj/g) || []).length).toBe(pages + 1);
  });
  it('title, sector and band, duration, seed', () => {
    for (const t of ['Exercise brief', b.title, 'Romania (RO)', 'ARGES (ARG)', 'FL245-FL660', '2718', '20 min, foundational traffic', '7 flights in the sector, peak 7 at 07:00']) expect(has(t), t).toBe(true);
  });
  it('warnings, hints, objectives, competencies, timeline, expected actions and criteria', () => {
    for (const w of b.warnings) expect(has(w.text.slice(0, 40)), w.code).toBe(true);
    for (const o of b.objectives) expect(has(o.label), o.type).toBe(true);
    for (const c of b.competencies) expect(has(c.name), c.name).toBe(true);
    for (const t of ['Hints: 1', '"Emergency" in "Emergency acknowledged within 30 s": no Emergency descent (7700) inject.', 'Teamwork: not observed by the simulator', 'Communication: no inject in this scenario', 'Self-Management & Continuous Development: not observed by the simulator', 'Doc 9868']) expect(has(t), t).toBe(true);
    for (const t of ['Traffic profile', 'expected vertical movements (from requested and exit levels)', 'Dashed line: load limit 6', 'Events timeline', '03:20', 'STCA AUA712 / TAR822', 'Expected controller actions', 'Assessment criteria']) expect(has(t), t).toBe(true);
    for (const c of b.criteria) expect(has(c), c).toBe(true);
    expect(has('nothing to act on')).toBe(true);
  });
  it('one bar per minute with flights, in two parts where some have an expected vertical movement and some are level', () => {
    // 10 minutes with expected vertical movements, 19 with level flights (every minute but the last): 29 filled rectangles
    expect((out.match(/ re\nf\n/g) || []).length).toBe(29);
    expect((out.match(/ l\n.* l\n.* l\nh\nf\n|\bh\nf\n/g) || []).length).toBe(b.injects.length); // a triangle under each inject
  });
  it('a brief with no injects or criteria says so', () => {
    const empty = briefOf({ ...scenario, criteria: [], objective: 'General radar handling.' }, { ...trace, injects: [] }, meta);
    const s = textOf(buildBriefPdf(empty, { compress: false }).output());
    expect(s).toContain('No injects in this scenario.');
    expect(s).toContain('No criteria in this scenario.');
    expect(s).toContain('Warnings: none');
    expect(s).toContain('Hints: none');
  });
});
