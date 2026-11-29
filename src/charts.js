// Small inline SVG charts for the Progress view, as strings (DOM-free). One measure per chart, so
// every chart has one axis. Colours come from CSS classes (styles.css .ch-*); each mark has a
// <title>, which the browser shows on hover, and the same numbers are in the tables beside them.
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const W = 300, H = 96, PAD = { l: 6, r: 6, t: 14, b: 16 };

/**
 * Bars, one per session, oldest on the left, with the value above each bar.
 * @param points [{ label (shown under the bar), value, title (hover text) }]
 */
export function barsSvg(points, aria) {
  const max = Math.max(1, ...points.map(p => p.value)), n = Math.max(1, points.length);
  const iw = W - PAD.l - PAD.r, ih = H - PAD.t - PAD.b, slot = iw / n, bw = Math.min(26, slot * 0.7), base = PAD.t + ih;
  const marks = points.map((p, k) => {
    const x = PAD.l + slot * k + (slot - bw) / 2, h = (p.value / max) * ih;
    // the bar is drawn from the baseline; a zero value is a short tick so the session still shows
    return `<g><title>${esc(p.title)}</title><rect class="ch-hit" x="${(PAD.l + slot * k).toFixed(1)}" y="${PAD.t}" width="${slot.toFixed(1)}" height="${ih + PAD.b}"/>`
      + (p.value > 0 ? `<rect class="ch-bar" x="${x.toFixed(1)}" y="${(base - h).toFixed(1)}" width="${bw.toFixed(1)}" height="${h.toFixed(1)}" rx="2"/>` : `<rect class="ch-zero" x="${x.toFixed(1)}" y="${base - 1}" width="${bw.toFixed(1)}" height="1"/>`)
      + `<text class="ch-val" x="${(x + bw / 2).toFixed(1)}" y="${(base - h - 3).toFixed(1)}">${esc(p.value)}</text>`
      + `<text class="ch-lab" x="${(x + bw / 2).toFixed(1)}" y="${H - 3}">${esc(p.label)}</text></g>`;
  }).join('');
  return `<svg class="ch" viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(aria)}"><line class="ch-axis" x1="${PAD.l}" x2="${W - PAD.r}" y1="${base}" y2="${base}"/>${marks}</svg>`;
}

/**
 * Closest pair per session against the separation minimum: a dot where separation was lost (value
 * in NM), an open circle on the minimum line where it was not (value null).
 * @param points [{ label, value (NM or null), title }]
 */
export function closestSvg(points, aria, minNM = 5) {
  const max = Math.max(minNM, ...points.filter(p => p.value !== null).map(p => p.value)), n = Math.max(1, points.length);
  const iw = W - PAD.l - PAD.r, ih = H - PAD.t - PAD.b, slot = iw / n, base = PAD.t + ih, y = v => base - (v / max) * ih;
  const marks = points.map((p, k) => {
    const cx = PAD.l + slot * (k + 0.5);
    return `<g><title>${esc(p.title)}</title><rect class="ch-hit" x="${(PAD.l + slot * k).toFixed(1)}" y="${PAD.t}" width="${slot.toFixed(1)}" height="${ih + PAD.b}"/>`
      + (p.value === null ? `<circle class="ch-open" cx="${cx.toFixed(1)}" cy="${y(minNM).toFixed(1)}" r="4"/>`
        : `<circle class="ch-dot" cx="${cx.toFixed(1)}" cy="${y(p.value).toFixed(1)}" r="4"/><text class="ch-val" x="${cx.toFixed(1)}" y="${(y(p.value) - 7).toFixed(1)}">${p.value.toFixed(1)}</text>`)
      + `<text class="ch-lab" x="${cx.toFixed(1)}" y="${H - 3}">${esc(p.label)}</text></g>`;
  }).join('');
  return `<svg class="ch" viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(aria)}"><line class="ch-axis" x1="${PAD.l}" x2="${W - PAD.r}" y1="${base}" y2="${base}"/>`
    + `<line class="ch-ref" x1="${PAD.l}" x2="${W - PAD.r}" y1="${y(minNM).toFixed(1)}" y2="${y(minNM).toFixed(1)}"/><text class="ch-ref-lab" x="${PAD.l}" y="${(y(minNM) - 7).toFixed(1)}">${minNM} NM</text>${marks}</svg>`;
}

/**
 * The last sessions of one objective as squares, oldest on the left: met, partly met, not met.
 * @param last [{ savedAt, met, graded }]
 */
export function squaresSvg(last) {
  const state = s => (s.met === s.graded ? 'met' : s.met ? 'part' : 'miss');
  const words = { met: 'met', part: 'partly met', miss: 'not met' };
  const cells = last.map((s, k) => `<rect class="ch-sq ch-${state(s)}" x="${k * 14}" y="1" width="11" height="11" rx="2"><title>${esc(s.savedAt.slice(0, 10))}: ${words[state(s)]} (${s.met}/${s.graded})</title></rect>`).join('');
  return `<svg class="ch-sqs" viewBox="0 0 ${Math.max(1, last.length * 14 - 3)} 13" width="${Math.max(1, last.length * 14 - 3)}" height="13" role="img" aria-label="${esc(last.map(s => words[state(s)]).join(', ') || 'no sessions')}">${cells}</svg>`;
}

/**
 * Exercise brief: flights in the sector per minute (src/exercise.js), one bar per minute, the part
 * with an expected vertical movement (from requested and exit levels) at the bottom of each bar. One measure (flights), so one axis; the load
 * limit is a dashed line (its value in the caller's legend), the peak carries its value, and each inject is a tick under its minute.
 * @param traffic [{ min, count, vertical }]
 * @param o { limit, peak: { min, count }, injects: [{ min, label }] }
 */
export function profileSvg(traffic, o = {}) {
  const PH = 120, PB = 26, n = Math.max(1, traffic.length), max = Math.max(1, o.limit || 0, ...traffic.map(m => m.count));
  const iw = W - PAD.l - PAD.r, ih = PH - PAD.t - PB, slot = iw / n, bw = Math.max(1, slot - 2), base = PAD.t + ih, y = v => base - (v / max) * ih;
  const bars = traffic.map((m, k) => {
    const x = PAD.l + slot * k + (slot - bw) / 2, lv = m.count - m.vertical;
    const title = `${String(m.min).padStart(2, '0')}:00 ${m.count} flight${m.count === 1 ? '' : 's'}, ${m.vertical} expected vertical movement${m.vertical === 1 ? '' : 's'}`;
    // expected vertical movements from the baseline, level flights above, a 1-unit gap between the two
    const vh = (m.vertical / max) * ih, lh = (lv / max) * ih;
    return `<g><title>${esc(title)}</title><rect class="ch-hit" x="${(PAD.l + slot * k).toFixed(1)}" y="${PAD.t}" width="${slot.toFixed(1)}" height="${ih}"/>`
      + (m.vertical ? `<rect class="ch-vert" x="${x.toFixed(1)}" y="${(base - vh).toFixed(1)}" width="${bw.toFixed(1)}" height="${vh.toFixed(1)}"/>` : '')
      + (lv ? `<rect class="ch-level" x="${x.toFixed(1)}" y="${(base - vh - lh).toFixed(1)}" width="${bw.toFixed(1)}" height="${Math.max(0.5, lh - (m.vertical ? 1 : 0)).toFixed(1)}"/>` : '')
      + '</g>';
  }).join('');
  const cx = min => PAD.l + slot * (min + 0.5);
  const ticks = traffic.filter(m => m.min % 5 === 0).map(m => `<text class="ch-lab" x="${cx(m.min).toFixed(1)}" y="${base + 10}">${m.min}</text>`).join('');
  const inj = (o.injects || []).map(i => `<g><title>${esc(`${String(i.min).padStart(2, '0')}:00 ${i.label}`)}</title><path class="ch-inj" d="M${cx(i.min).toFixed(1)} ${base + 13}l3 5h-6z"/></g>`).join('');
  const peak = o.peak && o.peak.count ? `<text class="ch-val" x="${cx(o.peak.min).toFixed(1)}" y="${(y(o.peak.count) - 3).toFixed(1)}">${o.peak.count}</text>` : '';
  // the limit's value goes in the legend beside the chart: bars over the line would hide a label on it
  const limit = o.limit ? `<line class="ch-ref" x1="${PAD.l}" x2="${W - PAD.r}" y1="${y(o.limit).toFixed(1)}" y2="${y(o.limit).toFixed(1)}"/>` : '';
  const aria = `Flights in the sector per minute, peak ${o.peak ? o.peak.count : 0}${o.peak ? ` at minute ${o.peak.min}` : ''}${o.limit ? `, load limit ${o.limit}` : ''}`;
  return `<svg class="ch" viewBox="0 0 ${W} ${PH}" role="img" aria-label="${esc(aria)}"><line class="ch-axis" x1="${PAD.l}" x2="${W - PAD.r}" y1="${base}" y2="${base}"/>${bars}${limit}${peak}${ticks}${inj}</svg>`;
}
