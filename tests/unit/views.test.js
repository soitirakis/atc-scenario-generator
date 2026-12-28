import { describe, it, expect } from 'vitest';
import RO from '../../data/RO/index.js';
import { loadCountry } from '../../src/country.js';
import { ViewLog, viewOf, viewAt, inView, isView, isViewEntry, zoomBand, sectorParts, dwellOf, outsideBefore, alertViews, VIEWS } from '../../src/views.js';

// The trainee's view log and what is read from it. The numbers below are worked out by hand.
const C = loadCountry(RO);
const v = (t, cx, cy, hw, hh = hw) => ({ t, cx, cy, hw, hh });

describe('the view log', () => {
  it('a view from the renderer: centre and half sizes in NM, to 0.1 NM', () => {
    // 800 x 500 px at 4 px per NM: 100 NM by 62.5 NM around the centre
    expect(viewOf({ cx: 10.04, cy: -3.26, sc: 4, w: 800, h: 500 })).toEqual({ cx: 10, cy: -3.3, hw: 100, hh: 62.5 });
  });
  it('at most one entry per simulated second (the last view in it), only when the view changes', () => {
    const log = new ViewLog();
    expect(log.note(0, { cx: 0, cy: 0, hw: 100, hh: 60 })).toBe(true);
    expect(log.note(0, { cx: 0, cy: 0, hw: 100, hh: 60 })).toBe(false); // unchanged
    expect(log.note(3, { cx: 0.04, cy: 0, hw: 100, hh: 60 })).toBe(false); // the same to 0.1 NM
    log.note(3, { cx: 5, cy: 0, hw: 100, hh: 60 });
    log.note(3, { cx: 9, cy: 1, hw: 50, hh: 30 }); // panned and zoomed in the same second: kept as one
    log.note(4, { cx: 9, cy: 1, hw: 50, hh: 30 });
    expect(log.list).toEqual([v(0, 0, 0, 100, 60), v(3, 9, 1, 50, 30)]);
    for (const [t, view] of [[5.5, { cx: 0, cy: 0, hw: 1, hh: 1 }], [-1, { cx: 0, cy: 0, hw: 1, hh: 1 }], [6, { cx: 0, cy: 0, hw: 0, hh: 1 }], [6, null]]) expect(log.note(t, view)).toBe(false);
    expect(log.list).toHaveLength(2);
  });
  it('keeps at most VIEWS.max entries', () => {
    const log = new ViewLog();
    for (let t = 0; t < VIEWS.max + 10; t++) log.note(t, { cx: t, cy: 0, hw: 50, hh: 50 });
    expect(log.list).toHaveLength(VIEWS.max);
  });
  it('a logged view is { t, cx, cy, hw, hh } and nothing else', () => {
    expect(isViewEntry(v(3, 1, 2, 3, 4))).toBe(true);
    expect(isViewEntry({ ...v(3, 1, 2, 3, 4), x: 1 })).toBe(false);
    expect(isViewEntry(v(3.5, 1, 2, 3, 4))).toBe(false);
    expect(isView({ cx: 1, cy: 2, hw: -1, hh: 4 })).toBe(false);
  });
});

describe('reading the views', () => {
  const views = [v(10, 0, 0, 20), v(40, 100, 0, 20), v(70, 0, 0, 120)];
  it('the view at a second: the last entry at or before it', () => {
    expect([viewAt(views, 9), viewAt(views, 10), viewAt(views, 39), viewAt(views, 40), viewAt(views, 1000)]).toEqual([null, views[0], views[0], views[1], views[2]]);
    expect(viewAt([], 5)).toBeNull();
    expect([inView(views[0], [20, -20]), inView(views[0], [20.1, 0])]).toEqual([true, false]);
  });
  it('zoom bands by view width', () => {
    // width is twice the half-width: 20, 50, 99.8, 100, 300, 500 NM
    expect([10, 25, 49.9, 50, 150, 250].map(hw => zoomBand({ hw }))).toEqual(['under 50 NM', '50–100 NM', '50–100 NM', '100–200 NM', '200–400 NM', '400 NM and over']);
  });
  it('the parts of a sector: the cells of its bounding box whose centre is in it, named by compass', () => {
    const square = { polys: [[[0, 0], [90, 0], [90, 90], [0, 90]]] };
    expect(sectorParts(square)).toEqual([
      { name: 'north-west', xy: [15, 15] }, { name: 'north', xy: [45, 15] }, { name: 'north-east', xy: [75, 15] },
      { name: 'west', xy: [15, 45] }, { name: 'centre', xy: [45, 45] }, { name: 'east', xy: [75, 45] },
      { name: 'south-west', xy: [15, 75] }, { name: 'south', xy: [45, 75] }, { name: 'south-east', xy: [75, 75] }]);
    // a triangle: the north-east half (y is south), with the cells on its diagonal edge
    const tri = { polys: [[[0, 0], [90, 0], [90, 90]]] };
    expect(sectorParts(tri).map(p => p.name)).toEqual(['north-west', 'north', 'north-east', 'centre', 'east', 'south-east']);
    for (const s of Object.values(C.sectors)) expect(sectorParts(s).length, s.id).toBeGreaterThan(0);
  });
  it('dwell: seconds per zoom band and per part of the sector, from the first view to the end', () => {
    const square = { polys: [[[0, 0], [90, 0], [90, 90], [0, 90]]] };
    // 10-40 s: 40 NM wide around (15, 15): the north-west only; 40-70 s: around (75, 75), 40 NM: the south-east;
    // 70-100 s: 240 NM wide: every part
    const d = dwellOf([v(10, 15, 15, 20), v(40, 75, 75, 20), v(70, 45, 45, 120)], square, 100);
    expect(d.total).toBe(100); expect(d.logged).toBe(90);
    expect(d.zoom).toEqual([{ band: 'under 50 NM', s: 60 }, { band: '50–100 NM', s: 0 }, { band: '100–200 NM', s: 0 }, { band: '200–400 NM', s: 30 }, { band: '400 NM and over', s: 0 }]);
    expect(Object.fromEntries(d.parts.map(p => [p.name, p.s]))).toEqual({ 'north-west': 60, north: 30, 'north-east': 30, west: 30, centre: 30, east: 30, 'south-west': 30, south: 30, 'south-east': 60 });
    // a view after the end counts nothing; no views: nothing logged
    expect(dwellOf([v(10, 15, 15, 20), v(150, 0, 0, 20)], square, 100).logged).toBe(90);
    expect(dwellOf([], square, 100).logged).toBe(0);
  });
});

describe('outside the view before an alert', () => {
  // an aircraft flying east 1 NM a second from x = 0 at t = 0; the view covers x from -10 to 10 until 50 s,
  // then x from 60 to 100
  const track = new Map(Array.from({ length: 101 }, (_, t) => [t, [t, 0]]));
  const views = [v(0, 0, 0, 10), v(50, 80, 0, 20)];
  it('counted back from the moment while it was outside', () => {
    expect(outsideBefore(views, track, 30)).toEqual({ outsideS: 20, from: null }); // out since 11 s: 11..30
    expect(outsideBefore(views, track, 5)).toEqual({ outsideS: 0, from: null }); // in view
    expect(outsideBefore(views, track, 59)).toEqual({ outsideS: 49, from: null }); // 11..49 under the first view, 50..59 under the second
    expect(outsideBefore(views, track, 60)).toEqual({ outsideS: 0, from: null });
  });
  it('stops where the aircraft appeared or no view was logged; unknown without either at the moment', () => {
    const late = new Map([...track].filter(([t]) => t >= 20));
    expect(outsideBefore(views, late, 30)).toEqual({ outsideS: 11, from: 'appeared' });
    expect(outsideBefore([v(25, 1000, 0, 5)], track, 30)).toEqual({ outsideS: 6, from: 'not logged' });
    expect(outsideBefore([v(25, 1000, 0, 5)], track, 20)).toEqual({ unknown: true });
    expect(outsideBefore(views, new Map(), 30)).toEqual({ unknown: true });
    expect(outsideBefore([v(0, 1000, 0, 5)], track, 3)).toEqual({ outsideS: 4, from: 'session start' });
  });
  it('per STCA alert: both aircraft at its start, and at the loss of separation when it came later', () => {
    const tracks = new Map([['AAA1', track], ['BBB2', new Map(Array.from({ length: 101 }, (_, t) => [t, [80, 0]]))]]);
    const record = { alerts: [{ id: 'S1', a: 'AAA1', b: 'BBB2', t: 30, losAt: 60 }, { id: 'S2', a: 'AAA1', b: 'BBB2', t: 5, losAt: null }, { id: 'S3', a: 'AAA1', b: 'BBB2', t: 55, losAt: 55 }] };
    expect(alertViews(record, views, tracks)).toEqual([
      { id: 'S1', stca: { t: 30, pair: [{ cs: 'AAA1', outsideS: 20, from: null }, { cs: 'BBB2', outsideS: 31, from: 'session start' }] }, los: { t: 60, pair: [{ cs: 'AAA1', outsideS: 0, from: null }, { cs: 'BBB2', outsideS: 0, from: null }] } },
      { id: 'S2', stca: { t: 5, pair: [{ cs: 'AAA1', outsideS: 0, from: null }, { cs: 'BBB2', outsideS: 6, from: 'session start' }] }, los: null },
      { id: 'S3', stca: null, los: { t: 55, pair: [{ cs: 'AAA1', outsideS: 45, from: null }, { cs: 'BBB2', outsideS: 0, from: null }] } }]);
  });
});
