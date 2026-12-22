import { describe, it, expect } from 'vitest';
import RO from '../../data/RO/index.js';
import { loadCountry } from '../../src/country.js';
import { DIFF, TYPES, MILITARY_TYPES } from '../../src/sim.js';
import { buildLocalScenario, buildClaudePrompt, INJECT_POOL, DURATIONS, CLAUDE_INJECTS } from '../../src/scenario.js';
import { runExercise } from '../../src/exercise.js';
import { allLevelFacts, levelFacts, sampleTrace, sectorTraffic, harderText, difficultyHelpHtml, LEVELS, SAMPLE } from '../../src/difficulty-help.js';

// The panel's numbers are checked against the generator itself (buildLocalScenario, buildClaudePrompt,
// runExercise), not against copies: a change to the traffic levels changes the panel with it.
const C = loadCountry(RO), sector = C.meta.defaultSector;
const build = (difficulty, duration, objective = SAMPLE.objective, seed = 1) => buildLocalScenario(C, { sector, difficulty, duration, seed, objective });

describe('traffic level facts', () => {
  it('covers every traffic level, in order', () => {
    expect(LEVELS).toEqual(Object.keys(DIFF));
    expect(allLevelFacts().map(f => f.label)).toEqual(LEVELS.map(l => DIFF[l].label));
  });
  for (const level of Object.keys(DIFF)) {
    it(`${level}: aircraft, conflicts and injects as the builder makes them`, () => {
      const f = levelFacts(level);
      expect(f.simulated).toBe(DIFF[level].count);
      expect(f.conflicts).toBe(build(level, 30).conflicts);
      expect(f.conflicts + f.conflictsExtra).toBe(build(level, 30, 'Conflict resolution before STCA.').conflicts);
      expect(f.pool).toEqual(INJECT_POOL[level]);
      expect(f.byLength.map(x => x.duration)).toEqual(DURATIONS);
      for (const x of f.byLength) {
        const scn = build(level, x.duration);
        expect(x.count).toBe(scn.injects.length);
        expect(x.types).toEqual(scn.injects.map(i => i.type));
      }
      // military and weather: the shortest session in which the builder picks them
      for (const m of [...f.military, ...f.weather]) {
        expect(build(level, m.from).injects.map(i => i.type)).toContain(m.type);
        for (const d of DURATIONS.filter(d => d < m.from)) expect(build(level, d).injects.map(i => i.type)).not.toContain(m.type);
      }
      expect(f.military.map(m => m.type)).toEqual(INJECT_POOL[level].filter(t => MILITARY_TYPES.includes(t)));
      expect(f.weather.map(m => m.type)).toEqual(INJECT_POOL[level].filter(t => t === 'WEATHER_CELL'));
      expect(buildClaudePrompt(C, { sector, difficulty: level, duration: 30, objective: 'x' })).toContain(`Choose ${f.claude[0]}-${f.claude[1]} injects`);
      expect(f.claude).toBe(CLAUDE_INJECTS[level]);
    });
  }
  it('the sentence on what each level adds, from the differences', () => {
    const [a, b, c] = allLevelFacts();
    expect(harderText(a)).toBe(`The entry level: ${DIFF.foundational.count} aircraft simulated at once, ${DIFF.foundational.conflicts} built-in conflict and ${INJECT_POOL.foundational.length} inject types, no military activity.`);
    const added = INJECT_POOL.intermediate.filter(t => !INJECT_POOL.foundational.includes(t));
    expect(harderText(b, a)).toBe(`Harder than Foundational: ${DIFF.intermediate.count - DIFF.foundational.count} more aircraft simulated at once, ${DIFF.intermediate.conflicts - DIFF.foundational.conflicts} more built-in conflict and ${added.length} more inject types (radio failure (7600), unplanned traffic, exit level coordination and late transfer from previous sector).`);
    expect(harderText(c, b)).toMatch(new RegExp(`^Harder than Intermediate: ${DIFF.advanced.count - DIFF.intermediate.count} more aircraft simulated at once, ${DIFF.advanced.conflicts - DIFF.intermediate.conflicts} more built-in conflicts and 2 more inject types \\(military area activation and emergency descent \\(7700\\)\\)\\.$`));
    // no more conflicts and no new types: only the aircraft
    expect(harderText({ ...b, pool: a.pool, conflicts: a.conflicts }, a)).toBe(`Harder than Foundational: ${DIFF.intermediate.count - DIFF.foundational.count} more aircraft simulated at once.`);
  });
});

describe('traffic in the training sector', () => {
  it('the sample session is the builder\'s scenario flown by the exercise run', () => {
    const t = sampleTrace(C, { sector, difficulty: 'foundational', duration: 20 }, 3);
    expect(t).toEqual(runExercise(C, build('foundational', 20, SAMPLE.objective, 3)));
  });
  it('typical is the median minute, peak the busiest, the mix the share of flights climbing or descending', () => {
    const tr = mins => ({ minutes: mins.map(([n, v]) => ({ in: Array.from({ length: n }, (_, i) => `A${i}`), vertical: Array.from({ length: v }, (_, i) => `A${i}`) })) });
    expect(sectorTraffic([tr([[2, 1], [4, 1], [6, 0]]), tr([[3, 0], [8, 2]])])).toEqual({ sessions: 2, typical: 4, peak: 8, verticalPct: 17 }); // 4 of 23
    expect(sectorTraffic([tr([[2, 0], [5, 0]])])).toMatchObject({ typical: 4, peak: 5, verticalPct: 0 }); // (2 + 5) / 2 rounded
    expect(sectorTraffic([])).toEqual({ sessions: 0, typical: 0, peak: 0, verticalPct: 0 });
  });
});

describe('the panel', () => {
  const facts = allLevelFacts();
  const counted = Object.fromEntries(LEVELS.map(l => [l, sectorTraffic(SAMPLE.seeds.map(seed => sampleTrace(C, { sector, difficulty: l, duration: 20 }, seed)))]));
  const html = difficultyHelpHtml({ facts, traffic: counted, sectorName: C.sectors[sector].name, duration: 20, current: 'intermediate' });
  const field = (level, f) => html.split(`data-level="${level}"`)[1].split(`data-f="${f}">`)[1].split('</dd>')[0].split('</p>')[0];

  it('shows each level\'s numbers as computed', () => {
    for (const f of facts) {
      const t = counted[f.level];
      expect(field(f.level, 'sector')).toBe(`typically ${t.typical}, peak ${t.peak} · ${DIFF[f.level].count} simulated at once`);
      expect(field(f.level, 'mix')).toBe(`${t.verticalPct}% of the flights in the sector`);
      expect(field(f.level, 'injects')).toContain(DURATIONS.map((d, k) => `${build(f.level, d).injects.length} at ${d}${k ? '' : ' min'}`).join(', '));
      expect(field(f.level, 'injects')).toContain(INJECT_POOL[f.level].map(x => TYPES[x]).join(', '));
      expect(field(f.level, 'conflicts')).toBe(`${DIFF[f.level].conflicts}, or ${DIFF[f.level].conflicts + 1} when the objective is about conflicts`);
      expect(field(f.level, 'claude')).toBe(`${CLAUDE_INJECTS[f.level].join('–')} injects`);
      expect(field(f.level, 'harder')).toBe(harderText(f, facts[facts.indexOf(f) - 1]));
    }
    expect(field('foundational', 'military')).toBe('None');
    expect(field('advanced', 'military')).toBe('Military area activation, 30 min sessions and longer');
    expect(field('foundational', 'weather')).toBe('CB cell and deviations, every session length');
    expect(html).toContain(`Aircraft counts are for ${C.sectors[sector].name} in 20 min sessions: ${SAMPLE.seeds.length} sample sessions per level`);
  });
  it('marks the selected level; levels not yet counted say so', () => {
    const h = difficultyHelpHtml({ facts, sectorName: 'X', duration: 30, current: 'advanced' });
    expect(h.match(/aria-current="true"/g)).toHaveLength(1);
    expect(h).toContain('data-level="advanced" aria-current="true"');
    expect(h.match(/counting…/g)).toHaveLength(2 * LEVELS.length);
    expect(difficultyHelpHtml({ facts, sectorName: 'A <b>', duration: 30, current: 'x' })).toContain('A &lt;b&gt;');
  });
});
