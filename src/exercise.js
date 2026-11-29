// Exercise brief: check and document a scenario file before it is run. DOM-free.
// runExercise plays the session headless and records a trace. Its only controller input is the
// assume, given as each flight is transferred to the sector (no clearances, so the traffic flies as
// planned). briefOf turns a trace into the brief (traffic per minute, conflicts, injects, objectives,
// competencies, warnings, hints). exerciseBrief does both from a scenario file.
import { Sim, TYPES, GRADING, DIFF } from './sim.js';
import { validateScenarioFile } from './scenario.js';
import { bandText } from './country.js';

/**
 * loadLimit: flights in the training sector in one minute above which the minute is flagged.
 * peakWindowMin: an inject within this many minutes of the traffic peak is "near the peak".
 * injectGapMin: two injects this many minutes apart or closer are flagged.
 * objectiveWords: words in the scenario's objective or criteria that suggest an inject type, with
 * the types that answer them. A match with none of those types among the injects gives a hint
 * (a keyword match, so not a warning).
 */
export const EXERCISE = {
  loadLimit: 12, peakWindowMin: 5, injectGapMin: 2,
  objectiveWords: [
    { re: /level bust/i, what: 'a level bust', types: ['LEVEL_BUST'] },
    { re: /weather|\bCB\b|deviat/i, what: 'weather deviations', types: ['WEATHER_CELL'] },
    { re: /radio failure|7600/i, what: 'a radio failure', types: ['RADIO_FAILURE'] },
    { re: /emergenc|7700|mayday/i, what: 'an emergency', types: ['EMERGENCY_DESCENT'] },
    { re: /military area|\bTSA\b|\bTRA\b/i, what: 'a military area', types: ['MILITARY_TSA', 'TSA_EXTENSION'] },
    { re: /short.?notice|extension|extended/i, what: 'a short-notice area extension', types: ['TSA_EXTENSION'] },
    { re: /unplanned|pop.?up|not coordinated|without (prior )?coordination/i, what: 'unplanned traffic', types: ['POPUP_TRAFFIC'] },
    { re: /(climb|level) request|higher (cruising )?level|requested cruising level/i, what: 'a level request', types: ['CLIMB_REQUEST'] },
    { re: /coordination (is )?answered|exit level change|next sector (asks|requests)/i, what: 'a coordination', types: ['COORD_REQUEST', 'COMLOSS', 'OAT_FORMATION'] },
    { re: /without transfer|late transfer|not transferred/i, what: 'a late transfer', types: ['LATE_TRANSFER'] },
    { re: /read.?back|hear.?back/i, what: 'a readback error', types: ['READBACK_ERROR'] },
    { re: /similar call.?sign|call.?sign confusion/i, what: 'similar callsigns', types: ['SIMILAR_CALLSIGN'] },
    { re: /comloss|\bQRA\b|scramble/i, what: 'COMLOSS and QRA', types: ['COMLOSS'] },
    { re: /\bOAT\b|formation|non.?RVSM/i, what: 'an OAT formation', types: ['OAT_FORMATION'] }
  ]
};

/**
 * The ten ATCO competencies, names only: ICAO PANS-TRG (Doc 9868), Ch. 2 App. 2, ATCO competency
 * framework, as listed in EUROCONTROL's "Competency-based training for Air Traffic Controllers"
 * presentation on icao.int. They follow the 2016/2017 framework; the current Doc 10056 (2nd edition,
 * 2022) may differ. No observable-behaviour text is copied (Doc 10056 is © ICAO, all rights reserved).
 * The simulator does not observe the last two (NOT_OBSERVED); no inject type maps to them.
 */
export const COMPETENCY_NAMES = [
  'Situational Awareness', 'Traffic & Capacity Management', 'Separation & Conflict Resolution', 'Communication', 'Coordination',
  'Management of Non-routine Situations', 'Problem Solving & Decision Making', 'Workload Management', 'Teamwork', 'Self-Management & Continuous Development'
];
const [SA, TCM, SEP, COM, CRD, NRS, PSD, WLM, TEAM, SELF] = COMPETENCY_NAMES;
export const NOT_OBSERVED = [TEAM, SELF];
/** Competencies each inject type exercises: this simulator's mapping, not ICAO's. */
export const COMPETENCIES = {
  CLIMB_REQUEST: [TCM, SEP, WLM],
  LEVEL_BUST: [SA, SEP],
  WEATHER_CELL: [SEP, NRS, PSD, WLM],
  RADIO_FAILURE: [SEP, COM, NRS],
  EMERGENCY_DESCENT: [SEP, NRS, PSD],
  MILITARY_TSA: [SA, TCM, SEP, CRD],
  POPUP_TRAFFIC: [SA, SEP],
  COORD_REQUEST: [TCM, CRD],
  LATE_TRANSFER: [SA, CRD],
  READBACK_ERROR: [COM],
  SIMILAR_CALLSIGN: [SA, COM],
  COMLOSS: [SEP, CRD, NRS, PSD],
  OAT_FORMATION: [SEP, CRD],
  TSA_EXTENSION: [SA, SEP, CRD, PSD]
};

/** What the controller is expected to do for each inject; GRADING[type].text is how it is measured. */
export const ACTIONS = {
  CLIMB_REQUEST: 'Check the traffic at the requested level and the exit level agreement, then clear the climb or refuse with a reason.',
  LEVEL_BUST: 'See the CLAM alert (CFL and selected level disagree), re-clear the level and check the traffic around it.',
  WEATHER_CELL: 'Answer each deviation request, give headings or directs round the cell, and keep the deviating aircraft separated.',
  RADIO_FAILURE: 'Recognise the 7600 squawk, try the aircraft on another frequency, and keep other traffic clear of it.',
  EMERGENCY_DESCENT: 'Acknowledge the emergency, keep the descent clear of other traffic down to FL100, and coordinate the diversion.',
  MILITARY_TSA: 'Before the area becomes active, route or level your traffic out of it within its vertical limits.',
  POPUP_TRAFFIC: 'Identify the unplanned flight, assume it, and separate it from the traffic it meets.',
  COORD_REQUEST: 'Check the new exit level against the traffic, answer within 60 s, and clear the aircraft to the agreed level.',
  LATE_TRANSFER: 'Assume the flight on its first call, coordinate with the previous sector, and fit it into the traffic.',
  READBACK_ERROR: 'Listen to the readback, catch the wrong level or heading, and correct it before the aircraft acts on it.',
  SIMILAR_CALLSIGN: 'Warn both flights of the similar callsigns, catch the clearance taken by the wrong one, and correct it.',
  COMLOSS: 'Notice the silence, notify the military at COMLOSS, answer the QRA coordination, and keep your traffic clear of the QRA.',
  OAT_FORMATION: 'Acknowledge the pre-notification and keep your traffic 5 NM or 2000 ft (1000 ft below FL290) from the formation.',
  TSA_EXTENSION: 'Get your traffic out of the new limits before the extension takes effect.'
};

/**
 * Expected vertical movement in a minute (from requested and exit levels): a departure below its
 * requested level, an arrival above its exit level (a controller would climb or descend them in the
 * sector), or a flight changing level. The run gives no clearances, so the only level changes it
 * flies are the scripted ones (built-in conflicts, injects).
 */
const vertical = a => Math.abs(a.sfl - a.fl) > 0.05 || (a.cat === 'dep' && a.fl < a.rfl - 0.5) || (a.cat === 'arr' && a.xfl !== null && a.fl > a.xfl + 0.5);

/**
 * Play a scenario (as validateScenarioFile returns it) headless to the end. The only controller input
 * is the assume: a flight transferred to the sector is assumed at once, a flight that arrives without
 * transfer as it calls inside the sector. That changes no trajectory, and injects that pick an assumed
 * flight (exit level coordination, similar callsigns) find one as in a session.
 * Returns the trace: per minute, the callsigns of the civil flights in the training sector and those
 * with an expected vertical movement; STCA per pair (first prediction and first loss of separation, in seconds,
 * and whether it is a built-in conflict); each inject as fired.
 */
export function runExercise(C, scenario) {
  const sim = new Sim(C);
  sim.load(structuredClone(scenario));
  // built-in conflicts are placed first, two by two
  const builtIn = new Set(), first = sim.ac.filter(a => a.conflict);
  for (let k = 0; k + 1 < first.length; k += 2) builtIn.add(pairKey(first[k], first[k + 1]));
  const minutes = Array.from({ length: scenario.duration }, () => ({ in: new Set(), vertical: new Set() }));
  const stca = new Map();
  while (!sim.ended) {
    assumeAll(sim);
    sim.step();
    const m = minutes[Math.min(scenario.duration - 1, Math.floor((sim.t - 1) / 60))];
    for (const a of sim.ac) if (a.lastIn && !a.oat) { m.in.add(a.cs); if (vertical(a)) m.vertical.add(a.cs); }
    for (const c of sim.stca) {
      const key = pairKey(c.a, c.b);
      if (!stca.has(key)) stca.set(key, { pair: [c.a.cs, c.b.cs].sort(), builtIn: builtIn.has(key), pred: null, los: null });
      const e = stca.get(key);
      if (e[c.level] === null) e[c.level] = sim.t;
    }
  }
  return {
    duration: scenario.duration,
    minutes: minutes.map(m => ({ in: [...m.in].sort(), vertical: [...m.vertical].sort() })),
    stca: [...stca.values()],
    builtIn: builtIn.size,
    injects: sim.scenario.injects.map(i => ({ min: i.min, type: i.type, at: i.firedAt, target: i.target, found: !!i.g }))
  };
}
/** The check run's only controller input: assume each flight transferred to us, and each one that calls inside without transfer. */
export function assumeAll(sim) {
  for (const a of sim.ac) if (a.ctl === 'pend' || (a.noXfer && a.lastIn)) sim.assume(a.id);
}
const pairKey = (a, b) => (a.id < b.id ? `${a.id}-${b.id}` : `${b.id}-${a.id}`);
/** The match widened to whole words: "emergenc" in "Emergency acknowledged" -> "Emergency". */
function wordAt(text, from, to) {
  while (from > 0 && /[\w-]/.test(text[from - 1])) from--;
  while (to < text.length && /[\w-]/.test(text[to])) to++;
  return text.slice(from, to);
}
const uniq = xs => [...new Set(xs)];
const mmss = min => `${String(min).padStart(2, '0')}:00`;
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;

/**
 * The brief from a scenario and its trace. `meta`: { country, countryName, sectorName, band }.
 * Settings from EXERCISE, overridden by `o`.
 */
export function briefOf(scenario, trace, meta = {}, o = {}) {
  const cfg = { ...EXERCISE, ...o };
  const traffic = trace.minutes.map((m, min) => ({ min, count: m.in.length, vertical: m.vertical.length, share: m.in.length ? m.vertical.length / m.in.length : 0 }));
  const peak = traffic.reduce((p, m) => (m.count > p.count ? m : p), traffic[0]);
  const flights = uniq(trace.minutes.flatMap(m => m.in)).length;
  const injects = trace.injects.slice().sort((a, b) => a.min - b.min).map(i => ({
    min: i.min, type: i.type, label: TYPES[i.type], target: i.found ? i.target : null,
    nearPeak: Math.abs(i.min - peak.min) <= cfg.peakWindowMin,
    objective: GRADING[i.type].text, action: ACTIONS[i.type], competencies: COMPETENCIES[i.type]
  }));
  const stca = trace.stca.slice().sort((a, b) => (a.pred ?? a.los) - (b.pred ?? b.los));

  const types = uniq(injects.map(i => i.type));
  const objectives = types.map(t => ({ type: t, label: TYPES[t], text: GRADING[t].text, injects: injects.filter(i => i.type === t).length }));
  // every competency, the ones no inject exercises with no types, the two the simulator cannot observe marked
  const competencies = COMPETENCY_NAMES.map(name => ({ name, types: types.filter(t => COMPETENCIES[t].includes(name)), observed: !NOT_OBSERVED.includes(name) }));

  const warnings = [];
  for (const i of injects) if (!i.target) warnings.push({ code: 'no-aircraft', text: `${mmss(i.min)} ${i.label}: found nothing to act on in the run, so it is not graded.` });
  for (let k = 1; k < injects.length; k++) {
    const a = injects[k - 1], b = injects[k];
    if (b.min - a.min <= cfg.injectGapMin) warnings.push({ code: 'close-injects', text: `${mmss(a.min)} ${a.label} and ${mmss(b.min)} ${b.label} are ${plural(b.min - a.min, 'minute')} apart.` });
  }
  const over = traffic.filter(m => m.count > cfg.loadLimit);
  if (over.length) warnings.push({ code: 'load', text: `${plural(over.length, 'minute')} over the load limit of ${cfg.loadLimit} flights (peak ${peak.count} at ${mmss(peak.min)}): ${over.map(m => mmss(m.min)).join(', ')}.` });
  const hints = [];
  for (const text of [scenario.objective, ...scenario.criteria]) for (const w of cfg.objectiveWords) {
    const m = text.match(w.re);
    if (!m || w.types.some(t => types.includes(t))) continue;
    const word = wordAt(text, m.index, m.index + m[0].length);
    hints.push({ word, in: text, types: w.types, text: `"${word}" in "${text}" suggests ${w.what}, but no inject gives one (${w.types.map(t => TYPES[t]).join(' or ')}).` });
  }

  const events = [
    ...injects.map(i => ({ t: i.min * 60, kind: 'inject', text: `${i.label}${i.target ? ` · ${i.target}` : ', nothing to act on'}` })),
    ...stca.flatMap(c => [
      c.pred !== null ? { t: c.pred, kind: 'stca', text: `STCA ${c.pair.join(' / ')}${c.builtIn ? ' (built-in conflict)' : ''}` } : null,
      c.los !== null ? { t: c.los, kind: 'los', text: `Loss of separation ${c.pair.join(' / ')} if not solved` } : null
    ].filter(Boolean)),
    { t: peak.min * 60, kind: 'peak', text: `Traffic peak: ${plural(peak.count, 'flight')} in the sector` }
  ].sort((a, b) => a.t - b.t || (a.kind === 'peak') - (b.kind === 'peak'));

  return {
    title: scenario.title, country: meta.country || null, countryName: meta.countryName || null,
    sector: scenario.sector, sectorName: meta.sectorName || scenario.sector, band: meta.band || null,
    difficulty: scenario.difficulty, difficultyLabel: DIFF[scenario.difficulty].label, duration: scenario.duration, seed: scenario.seed,
    objective: scenario.objective, criteria: scenario.criteria.slice(),
    settings: { loadLimit: cfg.loadLimit, peakWindowMin: cfg.peakWindowMin, injectGapMin: cfg.injectGapMin },
    traffic, peak, flights,
    conflicts: { planned: scenario.conflicts, placed: trace.builtIn, stca },
    injects, objectives, competencies, events, warnings, hints
  };
}

/**
 * The brief of a scenario file: { ok: true, brief } or { ok: false, errors } (from validateScenarioFile).
 * `countries` maps a country code to its loaded data, as for validateScenarioFile.
 */
export function exerciseBrief(file, countries, o = {}) {
  const r = validateScenarioFile(file, countries);
  if (!r.ok) return r;
  const C = countries[r.country], sec = C.sectors[r.scenario.sector];
  const meta = { country: r.country, countryName: C.meta.name, sectorName: sec.name, band: sec.band ? bandText(sec.band[0], sec.band[1]) : null };
  return { ok: true, brief: briefOf(r.scenario, runExercise(C, r.scenario), meta, o) };
}

/** File name for a brief's PDF, e.g. brief-ro-arg-1104.pdf. */
export const briefFileName = b => `brief-${b.country || 'xx'}-${b.sector}-${b.seed}.pdf`.toLowerCase();
