// The "?" panel beside the traffic level selector: what each level means. Every number comes from the
// config the generator uses (DIFF, INJECT_POOL, injectCount, conflictsFor, CLAUDE_INJECTS) or from
// sample sessions flown by the exercise brief's headless run, so the panel cannot drift from the
// traffic it describes. tests/unit/difficulty-help.test.js checks it against the builder itself.
import { DIFF, TYPES, MILITARY_TYPES } from './sim.js';
import { INJECT_POOL, injectCount, conflictsFor, CLAUDE_INJECTS, DURATIONS, buildLocalScenario } from './scenario.js';
import { runExercise } from './exercise.js';

export const LEVELS = Object.keys(DIFF);
const WEATHER_TYPES = ['WEATHER_CELL'];
/** The sample sessions counted per level: these seeds, the default objective (it moves no inject). */
export const SAMPLE = { seeds: [1, 2, 3, 4, 5], objective: 'General radar handling.' };

/** What the generator does at a traffic level, from its config alone. */
export function levelFacts(level) {
  const pool = INJECT_POOL[level];
  const byLength = DURATIONS.map(duration => { const n = injectCount(level, duration); return { duration, count: n, types: pool.slice(0, n) }; });
  const from = t => byLength.find(x => x.types.includes(t)).duration;
  return {
    level, label: DIFF[level].label, simulated: DIFF[level].count,
    conflicts: conflictsFor(level), conflictsExtra: conflictsFor(level, 'conflicts') - conflictsFor(level),
    pool, byLength, claude: CLAUDE_INJECTS[level],
    military: pool.filter(t => MILITARY_TYPES.includes(t)).map(type => ({ type, from: from(type) })),
    weather: pool.filter(t => WEATHER_TYPES.includes(t)).map(type => ({ type, from: from(type) }))
  };
}
export const allLevelFacts = () => LEVELS.map(levelFacts);

/** One sample session at a level, flown headless as for the exercise brief. */
export function sampleTrace(C, { sector, difficulty, duration }, seed) {
  return runExercise(C, buildLocalScenario(C, { sector, difficulty, duration, seed, objective: SAMPLE.objective }));
}
/** Flights in the training sector over sample sessions: the median minute, the busiest one, and the share climbing or descending. */
export function sectorTraffic(traces) {
  const minutes = traces.flatMap(t => t.minutes), counts = minutes.map(m => m.in.length).sort((a, b) => a - b);
  const flights = counts.reduce((s, n) => s + n, 0), vertical = minutes.reduce((s, m) => s + m.vertical.length, 0), mid = counts.length >> 1;
  return {
    sessions: traces.length,
    typical: counts.length ? (counts.length % 2 ? counts[mid] : Math.round((counts[mid - 1] + counts[mid]) / 2)) : 0,
    peak: counts.length ? counts[counts.length - 1] : 0,
    verticalPct: flights ? Math.round(100 * vertical / flights) : 0
  };
}

const lower = s => (/^[A-Z][a-z]/.test(s) ? s[0].toLowerCase() + s.slice(1) : s);
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
const list = xs => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`);
const fromText = d => (d === DURATIONS[0] ? 'every session length' : `${d} min sessions and longer`);

/** The plain sentence on what a level adds to the one before it. */
export function harderText(f, prev) {
  if (!prev) return `The entry level: ${f.simulated} aircraft simulated at once, ${plural(f.conflicts, 'built-in conflict')} and ${plural(f.pool.length, 'inject type')}${f.military.length ? '' : ', no military activity'}.`;
  const added = f.pool.filter(t => !prev.pool.includes(t)).map(t => lower(TYPES[t]));
  const more = [`${f.simulated - prev.simulated} more aircraft simulated at once`];
  if (f.conflicts > prev.conflicts) more.push(plural(f.conflicts - prev.conflicts, 'more built-in conflict'));
  if (added.length) more.push(`${plural(added.length, 'more inject type')} (${list(added)})`);
  return `Harder than ${prev.label}: ${list(more)}.`;
}

const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
/**
 * The panel. facts: allLevelFacts(); traffic: { level: sectorTraffic(...) } for the levels counted so far;
 * sectorName, duration: what the counts are for; current: the selected level.
 */
export function difficultyHelpHtml({ facts, traffic = {}, sectorName, duration, current }) {
  const sessions = Object.values(traffic)[0]?.sessions ?? SAMPLE.seeds.length;
  const head = `<p class="note">Aircraft counts are for ${esc(sectorName)} in ${duration} min sessions: ${sessions} sample sessions per level, flown with no controller input except assumes. Session length is set on the Scenario tab.</p>`;
  return head + '<div class="dh-levels">' + facts.map((f, i) => {
    const t = traffic[f.level], cur = f.level === current;
    const injects = f.byLength.map((x, k) => (k ? `${x.count} at ${x.duration}` : `${x.count} at ${x.duration} min`)).join(', ');
    const side = (xs, none) => (xs.length ? xs.map(x => `${esc(TYPES[x.type])}, ${fromText(x.from)}`).join('; ') : none);
    return `<section class="dh-level${cur ? ' cur' : ''}" data-level="${f.level}"${cur ? ' aria-current="true"' : ''}>
      <h4>${esc(f.label)}${cur ? ' <span class="tag">selected</span>' : ''}</h4>
      <dl>
        <dt>Aircraft in sector</dt><dd data-f="sector">${t ? `typically ${t.typical}, peak ${t.peak}` : '<span class="muted">counting…</span>'} · ${f.simulated} simulated at once</dd>
        <dt>Climbing or descending</dt><dd data-f="mix">${t ? `${t.verticalPct}% of the flights in the sector` : '<span class="muted">counting…</span>'}</dd>
        <dt>Injects</dt><dd data-f="injects">${injects}. Picked in this order: ${f.pool.map(x => esc(TYPES[x])).join(', ')}. An inject the objective names comes first.</dd>
        <dt>Built-in conflicts</dt><dd data-f="conflicts">${f.conflicts}, or ${f.conflicts + f.conflictsExtra} when the objective is about conflicts</dd>
        <dt>Military activity</dt><dd data-f="military">${side(f.military, 'None')}</dd>
        <dt>Weather</dt><dd data-f="weather">${side(f.weather, 'None')}</dd>
        <dt>Generate with Claude</dt><dd data-f="claude">${f.claude[0]}–${f.claude[1]} injects</dd>
      </dl>
      <p class="dh-harder" data-f="harder">${esc(harderText(f, facts[i - 1]))}</p>
    </section>`;
  }).join('') + '</div>';
}
