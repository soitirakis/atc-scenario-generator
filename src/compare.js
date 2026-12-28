// A trainee's session compared with a reference run of the same scenario: DOM-free, reads records only.
// Each run is played again with src/replay.js (its own Sim; neither the replay nor the Sim is changed) and
// sampled every second. Only records of the same scenario as loaded and the same seed are compared
// (scenarioKey). For each built-in conflict and each STCA alert pair present in both runs it says, per
// run, which aircraft were manoeuvred, with what kind of clearance and in which direction, how far each
// went off its original route and when the first action came after the alert: facts, never a score.
// Settings in COMPARE.
import { Replay } from './replay.js';
import { upgradeRecord } from './records.js';
import { sha256 } from './sha256.js';
import { angDiff } from './geo.js';

/**
 * beforeS: clearances to either aircraft count from this long before the alert;
 * afterClosestS: without an alert, they count up to this long after the pair's closest point;
 * offRouteAfterS: the distance off the route is measured up to this long after the window;
 * effectS: the turn after a direct and the speed change after a speed clearance are read this long later;
 * maxRuns: the "all runs" view shows at most this many runs (the most recent).
 */
export const COMPARE = { beforeS: 300, afterClosestS: 60, offRouteAfterS: 300, effectS: 60, maxRuns: 8 };

/**
 * The scenario a record ran, as loaded: its file without the title, objective and texts that change no
 * traffic, with the injects and wind it started with, and the seed. Records before version 7 have none.
 */
export function scenarioKey(record) {
  const r = upgradeRecord(record);
  if (!r || !r.replay) return null;
  const s = r.scenario;
  const core = { country: r.country, sector: s.sector, difficulty: s.difficulty, duration: s.duration, seed: s.seed, conflicts: s.conflicts, injects: r.replay.injects.map(i => [i.min, i.type]), wind: r.replay.wind };
  return sha256(JSON.stringify(core)).slice(0, 16);
}
export const sameScenario = (a, b) => { const k = scenarioKey(a); return k !== null && k === scenarioKey(b); };
export const pairKey = (a, b) => [a, b].sort().join(' / ');

/**
 * A run played again and sampled: per aircraft its original route (where it first appeared, then its
 * route points) and, by second, [x, y, fl, hdg, tas]; the built-in conflict pairs; the STCA alerts and the
 * clearances from the record. The record must replay exactly (checkReplay) for this to be its session.
 */
export function sampleRun(C, record, countries) {
  const rp = new Replay(C, record, countries), r = rp.record, tracks = new Map();
  const note = () => {
    for (const a of rp.sim.ac) {
      if (a.oat) continue;
      let tr = tracks.get(a.cs);
      if (!tr) { tr = { cs: a.cs, from: rp.sim.t, route: [[a.x, a.y], ...a.route.map(w => [w.xy[0], w.xy[1]])], pts: new Map() }; tracks.set(a.cs, tr); }
      tr.pts.set(rp.sim.t, [a.x, a.y, a.fl, a.hdg, a.tas]);
    }
  };
  // built-in conflicts are placed first, two by two (as src/exercise.js reads them)
  const first = rp.sim.ac.filter(a => a.conflict), conflicts = [];
  for (let k = 0; k + 1 < first.length; k += 2) conflicts.push([first[k].cs, first[k + 1].cs]);
  note();
  while (rp.step()) note();
  return { id: r.id, key: scenarioKey(r), savedAt: r.savedAt, trainee: r.trainee, end: rp.end, tracks, conflicts, alerts: r.alerts.map(a => ({ ...a })), clearances: r.clearances.filter(c => c.by !== 'system') };
}

/**
 * What both (or all) runs share: each built-in conflict (K1, K2, ...) and each STCA alert pair on the
 * trainee's traffic in one of them (A1, ...) that is in every run. In time order of the first run.
 */
export function sharedItems(runs) {
  if (!runs.length) return [];
  const [base, ...rest] = runs, items = [], seen = new Set();
  base.conflicts.forEach((p, k) => {
    const key = pairKey(...p);
    if (rest.every(r => r.conflicts.some(q => pairKey(...q) === key))) { items.push({ id: `K${k + 1}`, kind: 'conflict', pair: [...p].sort(), key }); seen.add(key); }
  });
  const alertPair = (r, key) => r.alerts.find(a => pairKey(a.a, a.b) === key);
  let n = 0;
  for (const a of [...base.alerts].sort((x, y) => x.t - y.t)) {
    const key = pairKey(a.a, a.b);
    if (seen.has(key)) continue;
    const all = runs.map(r => alertPair(r, key));
    if (all.every(Boolean) && all.some(x => x.ours)) { items.push({ id: `A${++n}`, kind: 'stca', pair: [a.a, a.b].sort(), key }); seen.add(key); }
  }
  return items;
}

/** A clearance's kind and direction: level, rate, heading, direct, speed; null for what is not a manoeuvre. */
export function clearanceKind(text) {
  let m;
  if ((m = /^(climb|descend) FL(\d+)/.exec(text))) return { kind: 'level', dir: m[1], value: `FL${m[2]}` };
  if ((m = /^(climb|descend) at (\d+) ft\/min/.exec(text))) return { kind: 'level', dir: m[1], value: `${m[2]} ft/min` };
  if ((m = /^approved: requests (climb|descend) FL(\d+)/.exec(text))) return { kind: 'level', dir: m[1], value: `FL${m[2]}`, request: true };
  if ((m = /^approved: requests (\d+)° (left|right) for weather/.exec(text))) return { kind: 'heading', dir: m[2], value: `${m[1]}°`, request: true };
  if ((m = /^turn heading (\d{3})/.exec(text))) return { kind: 'heading', heading: Number(m[1]) % 360, value: m[1] };
  if (text === 'resume own navigation') return { kind: 'heading', dir: 'resume own navigation', value: '' };
  if ((m = /^direct (\S+)/.exec(text)) || (m = /^approved: requests direct (\S+)/.exec(text))) return { kind: 'direct', value: m[1] };
  if ((m = /^speed (\d+) kt/.exec(text))) return { kind: 'speed', value: `${m[1]} kt` };
  if ((m = /^maintain (M\.\d+)/.exec(text))) return { kind: 'speed', value: m[1] };
  if (text === 'resume normal speed') return { kind: 'speed', dir: 'resume normal speed', value: '' };
  return null;
}

const at = (tr, t) => (tr ? tr.pts.get(t) : undefined);
/** The direction a clearance took the aircraft: the turn from its heading, or the speed change seen effectS later. */
function direction(c, k, tr) {
  if (k.dir) return k.dir;
  const now = at(tr, c.t), later = at(tr, c.t + COMPARE.effectS);
  if (!now) return '';
  if (k.kind === 'heading') { const d = Math.round(angDiff(now[3], k.heading)); return d === 0 ? 'no turn' : `${d < 0 ? 'left' : 'right'} ${Math.abs(d)}°`; }
  if (!later) return '';
  if (k.kind === 'direct') { const d = Math.round(angDiff(now[3], later[3])); return Math.abs(d) < 3 ? 'about straight on' : `${d < 0 ? 'left' : 'right'} ${Math.abs(d)}°`; }
  if (k.kind === 'speed') { const d = Math.round(later[4] - now[4]); return Math.abs(d) < 3 ? 'about the same speed' : d < 0 ? 'slower' : 'faster'; }
  return '';
}

/** Distance from a point to a polyline, NM. */
export function offLine(p, line) {
  let best = Infinity;
  for (let k = 0; k + 1 < line.length; k++) {
    const a = line[k], b = line[k + 1], dx = b[0] - a[0], dy = b[1] - a[1], L2 = dx * dx + dy * dy;
    const u = L2 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / L2)) : 0;
    best = Math.min(best, Math.hypot(p[0] - a[0] - u * dx, p[1] - a[1] - u * dy));
  }
  return line.length === 1 ? Math.hypot(p[0] - line[0][0], p[1] - line[0][1]) : best;
}
const r1 = v => Math.round(v * 10) / 10;

/** The pair's laterally closest point in a run: { t, nm, ft } (ft: the vertical distance then), or null if they never were on the radar together. */
export function closestOf(run, pair) {
  const [A, B] = pair.map(cs => run.tracks.get(cs));
  if (!A || !B) return null;
  let best = null;
  for (const [t, p] of A.pts) { const q = B.pts.get(t); if (!q) continue; const d = Math.hypot(p[0] - q[0], p[1] - q[1]); if (!best || d < best.nm) best = { t, nm: d }; }
  return best && { t: best.t, nm: r1(best.nm), ft: Math.round(Math.abs(A.pts.get(best.t)[2] - B.pts.get(best.t)[2]) * 100) };
}

/**
 * How a run resolved an item: its alert for the pair (the first), the window in which clearances to
 * either aircraft count (from beforeS before the alert to its end; without an alert, from the start to
 * afterClosestS after the closest point), the manoeuvres in it, the aircraft manoeuvred, each one's
 * greatest distance off its original route, and the first action at or after the alert start.
 */
export function resolutionOf(run, item) {
  const alert = run.alerts.filter(a => pairKey(a.a, a.b) === item.key).sort((x, y) => x.t - y.t)[0] || null;
  const closest = closestOf(run, item.pair);
  const from = alert ? Math.max(0, alert.t - COMPARE.beforeS) : 0;
  const to = alert ? (alert.end ?? run.end) : Math.min(run.end, (closest ? closest.t : run.end) + COMPARE.afterClosestS);
  const actions = run.clearances.filter(c => c.result === 'ok' && item.pair.includes(c.cs) && c.t >= from && c.t <= to)
    .map(c => { const k = clearanceKind(c.text); return k && { id: c.id, t: c.t, cs: c.cs, text: c.text, kind: k.kind, value: k.value, dir: direction(c, k, run.tracks.get(c.cs)) }; })
    .filter(Boolean);
  const manoeuvred = [...new Set(actions.map(x => x.cs))];
  const offRoute = Object.fromEntries(item.pair.map(cs => {
    const tr = run.tracks.get(cs); let m = 0;
    if (tr) for (const [t, p] of tr.pts) if (t >= from && t <= to + COMPARE.offRouteAfterS) m = Math.max(m, offLine(p, tr.route));
    return [cs, r1(m)];
  }));
  const after = alert ? actions.find(x => x.t >= alert.t) : null;
  return {
    alert: alert && { id: alert.id, t: alert.t, losAt: alert.losAt, end: alert.end, ours: alert.ours },
    window: [from, to], closest, actions, manoeuvred, offRoute,
    firstActionS: alert ? (after ? after.t - alert.t : null) : null,
    beforeAlert: alert ? actions.filter(x => x.t < alert.t).length : 0
  };
}

/** The comparison table's data: each shared item with how the trainee's run and the reference run resolved it. */
export function compareRuns(trainee, reference) {
  return sharedItems([trainee, reference]).map(item => ({ item, trainee: resolutionOf(trainee, item), reference: resolutionOf(reference, item) }));
}

/** One manoeuvre in words: "level descend FL340", "heading right 30° (120)", "direct left 25° (NERDI)", "speed slower (250 kt)". */
export function actionWords(a) {
  if (a.kind === 'level') return `level ${a.dir} ${a.value}`;
  const v = a.value ? ` (${a.value})` : '';
  if (a.kind === 'heading' && a.dir && /^(left|right)$/.test(a.dir)) return `heading ${a.dir} ${a.value}`; // an approved deviation request
  return `${a.kind} ${a.dir}${v}`.replace(/\s+/g, ' ').trim();
}

/**
 * The reference run of each scenario, per browser: { scenarioKey: record id } in `storage` (localStorage,
 * or null for none). It is the instructor's choice, not part of any record.
 */
export const REFERENCE_ITEM = 'atc.referenceRuns';
export function referenceStore(storage) {
  let mem = {};
  const read = () => { try { const v = storage && JSON.parse(storage.getItem(REFERENCE_ITEM) || '{}'); return v && typeof v === 'object' ? v : {}; } catch { return { ...mem }; } };
  const write = m => { mem = m; try { if (storage) storage.setItem(REFERENCE_ITEM, JSON.stringify(m)); } catch { /* kept in memory */ } };
  return {
    get: key => (storage ? read() : mem)[key] || null,
    set: (key, id) => write({ ...(storage ? read() : mem), [key]: id }),
    clear: key => { const m = { ...(storage ? read() : mem) }; delete m[key]; write(m); }
  };
}

/** Plain words for one run's resolution, as the table shows them. */
export function resolutionText(res) {
  const kinds = res.actions.map(a => `${a.cs} ${actionWords(a)}`);
  const off = Object.entries(res.offRoute).map(([cs, nm]) => `${cs} ${nm.toFixed(1)} NM`);
  const first = !res.alert ? 'no STCA alert'
    : res.firstActionS === null ? (res.beforeAlert ? `none after it (${res.beforeAlert} before)` : 'none')
      : `${res.firstActionS} s after it${res.beforeAlert ? ` (${res.beforeAlert} before)` : ''}`;
  return { manoeuvred: res.manoeuvred.length ? res.manoeuvred.join(', ') : 'none', clearances: kinds.length ? kinds.join('; ') : 'none', offRoute: off.join('; '), first };
}

/** The positions of the given aircraft from second `from` to `to`, for drawing: [{ cs, pts: [[x, y], ...] }]. */
export function trailsOf(run, pair, from, to) {
  return pair.map(cs => {
    const tr = run.tracks.get(cs), pts = [];
    if (tr) for (let t = Math.max(from, tr.from); t <= to; t++) { const p = tr.pts.get(t); if (p) pts.push([p[0], p[1]]); else if (pts.length) break; }
    return { cs, pts };
  });
}

/**
 * The runs of one scenario for the "all runs" view: records with the same scenarioKey as `record`, the
 * most recent COMPARE.maxRuns, `record` always among them. Returns them oldest first.
 */
export function runsOfScenario(record, records) {
  const k = scenarioKey(record);
  if (k === null) return [];
  const same = records.filter(r => r.id !== record.id && scenarioKey(r) === k).sort((a, b) => b.savedAt.localeCompare(a.savedAt)).slice(0, COMPARE.maxRuns - 1);
  return [...same, record].sort((a, b) => a.savedAt.localeCompare(b.savedAt));
}
