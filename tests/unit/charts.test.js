import { describe, it, expect } from 'vitest';
import { barsSvg, closestSvg, squaresSvg, profileSvg } from '../../src/charts.js';

const count = (s, re) => (s.match(re) || []).length;
const pts = vals => vals.map((v, k) => ({ label: `11-0${k + 1}`, value: v, title: `session ${k + 1}: ${v}` }));

describe('progress charts (inline SVG strings)', () => {
  it('bars: one bar per non-zero session, a tick for zero, value and date on each, a hover title on each', () => {
    const s = barsSvg(pts([2, 0, 1]), 'Losses of separation per session');
    expect(s).toMatch(/^<svg class="ch" viewBox="0 0 300 96" role="img" aria-label="Losses of separation per session">/);
    expect(count(s, /class="ch-bar"/g)).toBe(2);
    expect(count(s, /class="ch-zero"/g)).toBe(1);
    expect(count(s, /<title>/g)).toBe(3);
    for (const t of ['>2<', '>0<', '>1<', '>11-01<', '>11-03<', '<title>session 2: 0</title>']) expect(s, t).toContain(t);
  });
  it('bars scale to the largest value: it is the tallest, from the baseline', () => {
    const s = barsSvg(pts([4, 2]), 'x'), h = [...s.matchAll(/class="ch-bar" x="[\d.]+" y="([\d.]+)" width="[\d.]+" height="([\d.]+)"/g)].map(m => [+m[1], +m[2]]);
    expect(h[0][1]).toBeCloseTo(h[1][1] * 2, 1);
    expect(h[0][0] + h[0][1]).toBeCloseTo(h[1][0] + h[1][1], 1); // same baseline
  });
  it('closest pair: a dot with its value where separation was lost, an open circle on the 5 NM line where not', () => {
    const s = closestSvg(pts([0.1, null, 3.2]), 'Closest pair per session');
    expect(count(s, /class="ch-dot"/g)).toBe(2);
    expect(count(s, /class="ch-open"/g)).toBe(1);
    expect(s).toContain('>5 NM<');
    expect(s).toContain('>0.1<');
    const ref = +s.match(/class="ch-ref" x1="[\d.]+" x2="[\d.]+" y1="([\d.]+)"/)[1], open = +s.match(/class="ch-open" cx="[\d.]+" cy="([\d.]+)"/)[1];
    expect(open).toBe(ref);
  });
  it('squares: met, partly met, not met, oldest first, each with its date', () => {
    const s = squaresSvg([{ savedAt: '2026-11-01T10:00:00Z', met: 0, graded: 1 }, { savedAt: '2026-11-02T10:00:00Z', met: 1, graded: 2 }, { savedAt: '2026-11-03T10:00:00Z', met: 2, graded: 2 }]);
    expect([...s.matchAll(/class="ch-sq ch-(\w+)"/g)].map(m => m[1])).toEqual(['miss', 'part', 'met']);
    expect(s).toContain('aria-label="not met, partly met, met"');
    expect(s).toContain('<title>2026-11-02: partly met (1/2)</title>');
    expect(squaresSvg([])).toContain('aria-label="no sessions"');
  });
  it('text is escaped', () => {
    expect(barsSvg([{ label: '<b>', value: 1, title: 'a & "b"' }], 'x<y')).toContain('aria-label="x&lt;y"');
    expect(barsSvg([{ label: '<b>', value: 1, title: 'a & "b"' }], 'x')).toContain('<title>a &amp; &quot;b&quot;</title>');
  });
});

describe('exercise brief traffic profile', () => {
  const traffic = [{ min: 0, count: 2, vertical: 0 }, { min: 1, count: 4, vertical: 1 }, { min: 2, count: 3, vertical: 3 }, { min: 3, count: 0, vertical: 0 }];
  const s = profileSvg(traffic, { limit: 6, peak: { min: 1, count: 4 }, injects: [{ min: 2, label: 'Level bust' }] });
  const rects = cls => [...s.matchAll(new RegExp(`class="${cls}" x="([\\d.]+)" y="([\\d.]+)" width="[\\d.]+" height="([\\d.]+)"`, 'g'))].map(m => m.slice(1).map(Number));

  it('a bar per minute with flights: expected vertical movements at the bottom, level above, a hover title on each minute', () => {
    expect(rects('ch-vert')).toHaveLength(2);
    expect(rects('ch-level')).toHaveLength(2); // minute 2 is all climbing or descending, minute 3 has no flights
    expect(count(s, /<title>/g)).toBe(4 + 1);
    expect(s).toContain('<title>01:00 4 flights, 1 expected vertical movement</title>');
    expect(s).toContain('<title>02:00 Level bust</title>');
  });
  it('one axis: bars scale to the load limit when it is above the peak, and the limit is a dashed line', () => {
    const [vert1] = rects('ch-vert'), [, level1] = rects('ch-level');
    const base = vert1[1] + vert1[2];
    expect(base - level1[1]).toBeCloseTo(4 / 6 * (base - 14), 0); // 4 of 6 over the plot height
    expect(count(s, /class="ch-ref"/g)).toBe(1);
    expect(s).toContain('aria-label="Flights in the sector per minute, peak 4 at minute 1, load limit 6"');
  });
  it('the peak carries its value; minutes are labelled every 5', () => {
    expect(count(s, /class="ch-val"/g)).toBe(1);
    expect(s).toMatch(/class="ch-val"[^>]*>4</);
    expect(count(s, /class="ch-lab"/g)).toBe(1); // minute 0 only
    expect(count(s, /class="ch-inj"/g)).toBe(1);
  });
  it('without options: no limit line, no peak label, no marks', () => {
    const p = profileSvg(traffic);
    expect(p).not.toContain('ch-ref');
    expect(p).not.toContain('ch-val');
    expect(p).not.toContain('ch-inj');
  });
});

