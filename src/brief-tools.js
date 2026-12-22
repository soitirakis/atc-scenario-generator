// AI draft of the exercise brief's narrative: what Claude may read, and nothing else. DOM-free, no network.
// The computed brief (src/exercise.js, briefOf) decides; Claude only writes prose about it. Every item it
// may cite has an id: injects I1..., conflicts (STCA pairs of the run) K1..., the traffic peak P1,
// inject objectives O1..., warnings W1... The scenario holds no names, so nothing is pseudonymised.
import { fmtT } from './geo.js';
import { normNumber } from './debrief-tools.js';

/** The ids a narrative may cite: an inject, a conflict, the peak, an objective or a warning. */
export const BRIEF_ID = /(?<![\w-])[IKPOW][1-9]\d*(?![\w-])/g;
const CALLSIGN = /\b[A-Z]{3}\d{1,4}[A-Z]{0,2}\b/g;
const mm = min => `${String(min).padStart(2, '0')}:00`;

const tool = (name, description, properties = {}) => ({ name, description, input_schema: { type: 'object', properties, required: Object.keys(properties), additionalProperties: false } });
export const BRIEF_TOOLS = [
  tool('list_injects', 'Every inject of the exercise (I1, I2, ...): when it fires, what it is, the aircraft it acts on in the run (or none), whether it is near the traffic peak, its objective, the expected controller action and the competencies it exercises.'),
  tool('list_conflicts', 'Every STCA pair of the run with no controller input (K1, K2, ...): the aircraft, when STCA first predicts the conflict, when separation would be lost if nobody acts, and whether it is a built-in conflict of the scenario.'),
  tool('get_traffic_profile', 'Flights in the training sector each minute, with the expected vertical movements, the load limit, and the peak (P1).'),
  tool('list_objectives', 'The inject objectives (O1, O2, ...): what each type of inject is graded on, and how many injects of that type there are.'),
  tool('list_competencies', 'The ten ICAO ATCO competency names and the inject types that exercise each in this scenario.'),
  tool('list_warnings', 'The brief\'s warnings (W1, W2, ...): an inject with nothing to act on, injects close together, minutes over the load limit.')
];

/**
 * The context of a narrative draft: the overview (the first message), run(name, input) for the tools,
 * and what the checks need: ids (every citable id), numbers and times (in what Claude can read),
 * pairs (no "N of M" counts in a brief: empty), callsigns (the aircraft of the injects and conflicts),
 * injectTypes (the types of the brief's injects).
 */
export function briefContext(b) {
  const injects = b.injects.map((i, k) => ({
    id: `I${k + 1}`, time: mm(i.min), type: i.type, inject: i.label, aircraft: i.target || 'none: nothing to act on in the run', near_peak: i.nearPeak,
    objective: i.objective, expected_action: i.action, competencies: i.competencies
  }));
  const conflicts = b.conflicts.stca.map((c, k) => ({
    id: `K${k + 1}`, aircraft: c.pair.join(' / '), stca_predicted: c.pred === null ? null : fmtT(c.pred), separation_lost_if_not_solved: c.los === null ? null : fmtT(c.los), built_in: c.builtIn
  }));
  const peak = { id: 'P1', time: mm(b.peak.min), flights: b.peak.count };
  const objectives = b.objectives.map((o, k) => ({ id: `O${k + 1}`, inject: o.label, objective: o.text, injects: o.injects }));
  const warnings = b.warnings.map((w, k) => ({ id: `W${k + 1}`, text: w.text }));
  const overview = {
    exercise: { title: b.title, sector: `${b.sectorName} (${b.sector})`, levels: b.band || 'all levels', traffic: b.difficultyLabel, minutes: b.duration, seed: b.seed, flights: b.flights },
    objective: b.objective, criteria: b.criteria,
    peak, load_limit: b.settings.loadLimit, near_peak_window_min: b.settings.peakWindowMin,
    injects: injects.map(i => ({ id: i.id, time: i.time, inject: i.inject, aircraft: i.aircraft })),
    conflicts: conflicts.map(c => ({ id: c.id, aircraft: c.aircraft, stca_predicted: c.stca_predicted })),
    built_in_conflicts: { planned: b.conflicts.planned, placed: b.conflicts.placed },
    note: 'From a run of the scenario with no controller input: conflicts are not solved and no clearances are given.'
  };
  const TOOLS = {
    list_injects: () => injects,
    list_conflicts: () => conflicts,
    get_traffic_profile: () => ({ load_limit: b.settings.loadLimit, peak, minutes: b.traffic.map(m => ({ time: mm(m.min), flights: m.count, expected_vertical: m.vertical })) }),
    list_objectives: () => objectives,
    list_competencies: () => b.competencies.map(c => ({ name: c.name, inject_types: c.types.map(t => (b.injects.find(i => i.type === t) || {}).label || t), observed_by_the_simulator: c.observed })),
    list_warnings: () => warnings
  };
  const run = (name, input) => {
    const fn = TOOLS[name];
    if (!fn) return { ok: false, content: JSON.stringify({ error: `Unknown tool ${name}. The tools are ${Object.keys(TOOLS).join(', ')}.` }) };
    return { ok: true, content: JSON.stringify(fn(input || {})) };
  };
  const all = JSON.stringify([overview, ...Object.keys(TOOLS).map(k => TOOLS[k]())]);
  return {
    overview, run,
    ids: new Set([...injects, ...conflicts, peak, ...objectives, ...warnings].map(x => x.id)),
    numbers: new Set((all.match(/\d+(?:\.\d+)?/g) || []).map(normNumber)),
    times: new Set(all.match(/\b\d{2,}:\d{2}\b/g) || []),
    pairs: new Set(),
    callsigns: new Set(all.match(CALLSIGN) || []),
    injectTypes: new Set(b.injects.map(i => i.type))
  };
}
