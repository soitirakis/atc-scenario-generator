// The trainee's view of the radar: what part of the airspace was on the trainee's screen, logged with the
// simulated time. UI data, not Sim state: main.js logs it from the trainee's radar (the solo window, or the
// trainee window through the link), the record keeps it (views, version 7) and the replay draws it.
// DOM-free: the dwell summary and the time each aircraft of an STCA pair was outside the view are computed
// here from the views and the replayed positions. Settings in VIEWS.
import { inSector } from './country.js';

/**
 * max: entries kept per record (one per simulated second at most, only when the view changes).
 * zoomBands: view widths in NM where one zoom band ends and the next starts.
 * grid: the sector's bounding box is split grid × grid for the dwell per part of the sector.
 */
export const VIEWS = { max: 5400, zoomBands: [50, 100, 200, 400], grid: 3 };
const PART_NAMES = { 3: ['north-west', 'north', 'north-east', 'west', 'centre', 'east', 'south-west', 'south', 'south-east'] };

const r1 = v => Math.round(v * 10) / 10;
/** A view from the renderer's state (src/render.js V): centre and half-width and half-height, in NM. */
export const viewOf = V => ({ cx: r1(V.cx), cy: r1(V.cy), hw: r1(V.w / 2 / V.sc), hh: r1(V.h / 2 / V.sc) });
const VIEW_KEYS = ['cx', 'cy', 'hw', 'hh'];
/** A view as the link or a record carries it: four finite numbers, the half sizes above 0. */
export const isView = v => !!v && typeof v === 'object' && VIEW_KEYS.every(k => typeof v[k] === 'number' && Number.isFinite(v[k])) && v.hw > 0 && v.hh > 0;
/** A logged view: a view and its simulated time t (whole seconds). */
export const isViewEntry = v => isView(v) && Number.isInteger(v.t) && v.t >= 0 && Object.keys(v).length === 5;
const same = (a, b) => VIEW_KEYS.every(k => a[k] === b[k]);

/** The view log of a session: at most one entry per simulated second (the last view in it), only when the view changes. */
export class ViewLog {
  constructor() { this.list = []; }
  note(t, view) {
    if (!isView(view) || !Number.isInteger(t) || t < 0) return false;
    const v = { cx: r1(view.cx), cy: r1(view.cy), hw: r1(view.hw), hh: r1(view.hh) }, last = this.list[this.list.length - 1];
    if (last && same(last, v)) return false;
    if (last && last.t === t) { Object.assign(last, v); return true; }
    if (this.list.length >= VIEWS.max) return false;
    this.list.push({ t, ...v });
    return true;
  }
}

/** The view at simulated time t: the last entry at or before it, or null before the first. */
export function viewAt(views, t) {
  let lo = 0, hi = views.length - 1, best = null;
  while (lo <= hi) { const m = (lo + hi) >> 1; if (views[m].t <= t) { best = views[m]; lo = m + 1; } else hi = m - 1; }
  return best;
}
export const inView = (v, p) => Math.abs(p[0] - v.cx) <= v.hw && Math.abs(p[1] - v.cy) <= v.hh;

/** The zoom band of a view, by its width: "50–100 NM". */
export function zoomBand(v) {
  const w = 2 * v.hw, B = VIEWS.zoomBands, k = B.findIndex(b => w < b);
  return k === 0 ? `under ${B[0]} NM` : k < 0 ? `${B[B.length - 1]} NM and over` : `${B[k - 1]}–${B[k]} NM`;
}
const bandNames = () => [`under ${VIEWS.zoomBands[0]} NM`, ...VIEWS.zoomBands.slice(1).map((b, k) => `${VIEWS.zoomBands[k]}–${b} NM`), `${VIEWS.zoomBands[VIEWS.zoomBands.length - 1]} NM and over`];

/** The parts of a sector for the dwell summary: the cells of its bounding box whose centre is in the sector. */
export function sectorParts(sec) {
  const pts = sec.polys.flat(), g = VIEWS.grid;
  const x0 = Math.min(...pts.map(p => p[0])), x1 = Math.max(...pts.map(p => p[0])), y0 = Math.min(...pts.map(p => p[1])), y1 = Math.max(...pts.map(p => p[1]));
  const cells = [];
  for (let r = 0; r < g; r++) for (let c = 0; c < g; c++) { // y is south: the first row is the north
    const xy = [x0 + (c + 0.5) * (x1 - x0) / g, y0 + (r + 0.5) * (y1 - y0) / g];
    cells.push({ name: (PART_NAMES[g] || [])[r * g + c] || `row ${r + 1}, column ${c + 1}`, xy, inside: inSector(xy, sec) });
  }
  const inside = cells.filter(x => x.inside);
  return (inside.length ? inside : cells).map(({ name, xy }) => ({ name, xy }));
}

/**
 * Where the trainee looked: seconds per zoom band and per part of the sector (a part counts while its
 * centre is in the view), from the first logged view to endS. logged: seconds with a view; total: endS.
 */
export function dwellOf(views, sec, endS) {
  const zoom = Object.fromEntries(bandNames().map(b => [b, 0])), parts = sectorParts(sec).map(p => ({ ...p, s: 0 }));
  let logged = 0;
  views.forEach((v, k) => {
    const from = Math.min(v.t, endS), to = Math.min(k + 1 < views.length ? views[k + 1].t : endS, endS), d = Math.max(0, to - from);
    if (!d) return;
    logged += d; zoom[zoomBand(v)] += d;
    for (const p of parts) if (inView(v, p.xy)) p.s += d;
  });
  return { total: endS, logged, zoom: Object.entries(zoom).map(([band, s]) => ({ band, s })), parts: parts.map(({ name, s }) => ({ name, s })) };
}

/**
 * How long an aircraft had been outside the trainee's view before time m: counted back second by second
 * from m while it was outside. track: its displayed positions by second (Map t -> [x, y]). from says why
 * the count stops other than the aircraft being in view: 'appeared' (it was not on the radar before) or
 * 'not logged' (no view logged before). unknown when no view or no position is known at m.
 */
export function outsideBefore(views, track, m) {
  if (!track || !track.has(m) || !viewAt(views, m)) return { unknown: true };
  let s = m, n = 0;
  for (; s >= 0; s--) {
    const p = track.get(s), v = viewAt(views, s);
    if (!p) return { outsideS: n, from: 'appeared' };
    if (!v) return { outsideS: n, from: 'not logged' };
    if (inView(v, p)) break;
    n++;
  }
  return { outsideS: n, from: s < 0 ? 'session start' : null };
}

/**
 * For each STCA alert of the record, at its start and (when separation was lost later) at the loss:
 * for each aircraft of the pair, outsideBefore. tracks: Map callsign -> Map t -> [x, y] (src/replay.js).
 * Information beside the findings, not a finding.
 */
export function alertViews(record, views, tracks) {
  return (record.alerts || []).map(a => {
    const at = m => ({ t: m, pair: [a.a, a.b].map(cs => ({ cs, ...outsideBefore(views, tracks.get(cs), m) })) });
    return { id: a.id, stca: a.losAt === a.t ? null : at(a.t), los: a.losAt === null ? null : at(a.losAt) };
  });
}
