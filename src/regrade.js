// Re-grading a saved record with the current rules, where the record holds what they need. DOM-free; it
// only reads the record. A record keeps the inject results of the engine that saved it, and grading has
// changed since some records were saved (busy2.json: DLH753's level request, cleared at 17:14 after the
// request at 17:00, is "not met" because before #54 a clearance did not answer a request). The AI
// debrief reads records through regradeRecord, so the model and the instructor see current results, and
// are told which results it could not check.
//
// The record's schemaVersion says which engine graded it: a change to grading bumps SCHEMA_VERSION
// (version 6 changed no grading: it adds the AI debrief review).
// ENGINE_CHANGES lists the grading changes made since each version: upTo is the last version that may
// have been graded before the change (#54, #57 and #58 came after version 4 without a bump, so a
// version 4 record may have either).
import { TYPES, GRADING, RESPONSES, TARGETING } from './sim.js';
import { upgradeRecord, byTrainee } from './records.js';
import { fmtT } from './geo.js';

const ONE_AIRCRAFT = Object.keys(TARGETING.minStayS).filter(t => t !== 'WEATHER_CELL');
export const ENGINE_CHANGES = [
  { pr: 53, upTo: 3, types: ONE_AIRCRAFT, text: 'an inject the trainee must answer on one aircraft is not graded when that aircraft was not on the frequency or left before it could be answered', plain: 'an inject on one aircraft is no longer graded when that aircraft was not on the trainee\'s frequency or left before it could be answered' },
  { pr: 54, upTo: 4, types: ['CLIMB_REQUEST', 'COORD_REQUEST', 'WEATHER_CELL'], text: 'a request is answered by a reply or by a clearance on its subject, timed to that transmission; a deviation less than 30 s after its request does not count against the trainee', plain: 'a request now counts as answered by a reply or by a clearance on what was asked (any level clearance for a level request), timed to that transmission; a deviation less than 30 s after its request no longer counts against the trainee' },
  { pr: 57, upTo: 4, types: Object.keys(TYPES), text: 'an objective still open when the session ends is not graded', plain: 'an objective still open when the session ends is no longer graded' },
  { pr: 58, upTo: 4, types: ['WEATHER_CELL'], text: 'requests from any of the trainee\'s aircraft near the cell count, not only the flight the inject names', plain: 'for a CB cell, deviation requests from any of the trainee\'s aircraft near the cell now count, not only the flight the inject names' }
];

// a reply to a pilot request (Sim.answer): approved, refused (unable) or acknowledged
const REPLY = /^(approved|refused|acknowledged): /;

/**
 * An inject's result under the current rules, from the record: { result, pr } where the record allows
 * it (result null: not graded), or null where it does not. Only these changes can be checked: an
 * aircraft already transferred when the inject fired (#53), a result still pending at the end (#57),
 * and a level request's answer (#54).
 */
function current(r, i) {
  if (i.status !== 'fired' || i.firedAt === null || i.firedAt === undefined) return null;
  const own = r.clearances.filter(c => byTrainee(c) && c.cs === i.target && c.result === 'ok');
  if (ONE_AIRCRAFT.includes(i.type) && i.target) {
    const x = own.find(c => /^transfer\b/.test(c.text) && c.t <= i.firedAt);
    if (x) return { pr: 53, result: null, reason: `${i.target} was not on your frequency (transferred at ${fmtT(x.t)}, before the inject fired at ${fmtT(i.firedAt)})` };
  }
  if (i.result && i.result.state === 'pending') return { pr: 57, result: null, reason: `the session ended ${r.elapsedS - i.firedAt} s after it fired, before it could be judged` };
  if (i.type === 'CLIMB_REQUEST' && i.target && i.result) {
    const limit = GRADING.CLIMB_REQUEST.answerS;
    const by = own.find(c => c.t >= i.firedAt && (REPLY.test(c.text) || RESPONSES.subjects.climb.test(c.text)));
    if (by) {
      const s = by.t - i.firedAt, what = REPLY.test(by.text) ? by.text.split(':')[0] : by.text;
      return { pr: 54, result: s <= limit ? { state: 'met', t: s, reason: `answered after ${s} s (${what})` } : { state: 'not met', t: s, reason: `answered after ${s} s (${what}), limit ${limit} s` } };
    }
    if (r.elapsedS - i.firedAt > limit) return { pr: 54, result: { state: 'not met', t: null, reason: `no clearance or reply within ${limit} s` } };
  }
  return null;
}

/**
 * A record with its inject results re-graded with the current rules where the record allows it.
 * Returns { record, regraded, olderEngine }: regraded lists the results that changed, with the stored
 * one; olderEngine the results it kept that a later grading change may affect (by record version).
 */
export function regradeRecord(record) {
  const r = upgradeRecord(record), version = r.savedVersion ?? r.schemaVersion, regraded = [], olderEngine = [];
  const injects = r.injects.map(i => {
    const cur = current(r, i);
    const pending = ENGINE_CHANGES.filter(c => version <= c.upTo && c.types.includes(i.type) && i.result);
    if (cur) {
      // checked against the current rules: a change of state replaces the stored result, a new wording does not
      const result = cur.result ? { ...cur.result } : null;
      if ((result && result.state) === (i.result && i.result.state)) return i;
      regraded.push({ id: i.id, type: i.type, target: i.target, stored: i.result, current: result, ...(result ? {} : { reason: cur.reason }), pr: cur.pr });
      return { ...i, result };
    }
    // nothing to re-grade from the record: the stored result stands, with the changes it may predate.
    // A result that is met is not affected by #57 (open at the end) or #53 (not graded)
    const may = pending.filter(c => !(c.pr === 57 && i.result.state !== 'pending') && !(c.pr === 53 && i.result.state === 'met'));
    if (may.length) olderEngine.push({ id: i.id, type: i.type, target: i.target, prs: may.map(c => c.pr) });
    return i;
  });
  return { record: { ...r, injects }, version, regraded, olderEngine };
}

/** What the debrief says about grading: re-graded results and the ones from an older engine, in words. */
export function gradingNote(g, version = g.version) {
  const word = x => (x ? `${x.state}${x.reason ? ` (${x.reason})` : ''}` : 'not graded');
  const change = pr => ENGINE_CHANGES.find(c => c.pr === pr);
  return {
    record_version: version,
    regraded: g.regraded.map(x => `${x.id} ${TYPES[x.type]}${x.target ? ` · ${x.target}` : ''}: stored ${word(x.stored)}; with the current rules ${x.current ? word(x.current) : `not graded (${x.reason})`} (#${x.pr}: ${change(x.pr).text})`),
    older_engine: g.olderEngine.map(x => `${x.id} ${TYPES[x.type]}${x.target ? ` · ${x.target}` : ''}: graded by the engine that saved this record (version ${version}); it could not be checked against ${x.prs.map(p => `#${p} (${change(p).text})`).join('; ')}`)
  };
}

/**
 * The same for the instructor, in plain words and with no change numbers: per result, what it was, what
 * it is with the current rules and which rule changed; for one that could not be re-graded, what changed
 * since and that the instructor should check it.
 */
export function instructorNotes(g) {
  const word = x => (x ? `${x.state}${x.reason ? ` (${x.reason})` : ''}` : 'not graded');
  const plain = pr => ENGINE_CHANGES.find(c => c.pr === pr).plain;
  const name = x => `${TYPES[x.type]}${x.target ? ` · ${x.target}` : ''}`;
  return [
    ...g.regraded.map(x => `${name(x)}: was ${word(x.stored)}; with the current rules ${x.current ? word(x.current) : `not graded, because ${x.reason}`}. The rules changed: ${plain(x.pr)}.`),
    ...g.olderEngine.map(x => `${name(x)}: graded by an older version of the rules, and the record does not hold what is needed to grade it again. Since then: ${x.prs.map(plain).join('; ')}. Check this inject yourself.`)
  ];
}
