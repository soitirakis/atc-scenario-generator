// ATCO competencies shared by the exercise brief (src/exercise.js) and the findings (src/findings.js).
// DOM-free, data only.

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
