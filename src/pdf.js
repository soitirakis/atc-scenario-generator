// PDF debrief from a session record (src/records.js), built offline with jsPDF (MIT), which Vite
// bundles into the single-file build. DOM-free: the unit tests build the PDF in Node.
import { jsPDF } from 'jspdf';
import { statRows, summary } from './records.js';
import { fmtT } from './geo.js';
import { TYPES } from './sim.js';
import { findingsOf, competencySummary, quantity, summaryWords, alertResponses, alertWords } from './findings.js';
import { upgradeRecord } from './records.js';
import { approvedOf } from './ai-review.js';
import { MODELS } from './debrief-core.js';

export const TRAINING_MARK = 'Training aid, not an official assessment';

// A4 portrait, millimetres
const W = 210, H = 297, M = 15, CW = W - 2 * M, BOTTOM = H - 16;
const INK = [20, 28, 36], MUTED = [96, 108, 118], LINE = [190, 198, 204], ALERT = [190, 40, 30], WARN = [170, 110, 0], OK = [30, 120, 60];
// characters the PDF standard fonts (WinAnsi) have beyond Latin-1
const WINANSI = new Set('€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ');

/**
 * Text for the PDF standard fonts. They cover Latin-1 and WinAnsi only, so other letters lose
 * their accents (ș → s, ă → a, ő → o); anything left over becomes "?".
 */
export function pdfText(s) {
  return [...String(s ?? '')].map(ch => {
    if (ch.charCodeAt(0) <= 0xff || WINANSI.has(ch)) return ch;
    const base = ch.normalize('NFD').replace(/[̀-ͯ]/g, '');
    return [...base].every(c => c.charCodeAt(0) <= 0xff) ? base : '?';
  }).join('');
}

const fmtSaved = iso => `${iso.slice(0, 10)} ${iso.slice(11, 16)} UTC`;

/**
 * The debrief PDF of a record.
 * @param rec  a valid session record (schemaVersion 3)
 * @param o    { countryName, compress (default true) }
 * @returns the jsPDF document (save with doc.output('blob') or doc.output('arraybuffer'))
 */
/**
 * An AI draft as the instructor approved it (approvedOf, src/ai-review.js), under "AI-drafted, approved
 * by instructor": the model and date, the approval line, and the accepted and edited items only, edited
 * ones marked; a note for items still pending. Nothing when there is no draft. stale: the draft was made
 * for an earlier version of what it describes, so it is left out and the note says so.
 */
function printApproved(review, { heading, para, room, gap }, { what = 'item', stale = null } = {}) {
  const ai = approvedOf(review);
  if (!ai) return;
  heading(ai.heading);
  if (stale) { para(stale, 9.5, 'bold', WARN); return; }
  para(`${MODELS[ai.model] ? MODELS[ai.model].label : ai.model}, drafted ${fmtSaved(ai.date)}. The instructor reviewed each ${what}: only the accepted and edited ones are printed, edited ones marked.`, 8.5, 'italic', MUTED);
  gap(1);
  para(ai.line + '.', 10, 'bold');
  if (ai.pending) para(`${ai.pending} item${ai.pending === 1 ? ' was' : 's were'} still pending when this PDF was made, and ${ai.pending === 1 ? 'is' : 'are'} left out. Finish the review in the app to include ${ai.pending === 1 ? 'it' : 'them'}.`, 9.5, 'bold', WARN);
  if (!ai.items.length) para('No item was approved.', 10, 'italic', MUTED);
  for (const it of ai.items) {
    room(16);
    gap(2);
    para(`${it.label}${it.competency ? ` · ${it.competency}` : ''}${it.edited ? ' · edited by instructor' : ''}`, 9.5, 'bold', it.edited ? WARN : INK);
    para(it.text, 10);
  }
}

export function buildDebriefPdf(rec, o = {}) {
  const doc = new jsPDF({ unit: 'mm', format: 'a4', compress: o.compress !== false });
  doc.setProperties({ title: pdfText(`Session debrief: ${rec.scenario.title}`), subject: TRAINING_MARK, creator: 'ATC Scenario Generator' });
  let y = M;
  const font = (size, style = 'normal', color = INK) => { doc.setFont('helvetica', style); doc.setFontSize(size); doc.setTextColor(...color); };
  const lh = size => size * 0.3528 * 1.3; // line height in mm for a font size in pt
  const newPage = () => { doc.addPage(); y = M; };
  const room = h => { if (y + h > BOTTOM) newPage(); };
  const lines = (text, width) => doc.splitTextToSize(pdfText(text), width);
  /** Wrapped paragraph at x, breaking across pages line by line. */
  const para = (text, size = 10, style = 'normal', color = INK, x = M, width = CW) => {
    font(size, style, color);
    for (const l of lines(text, width)) { room(lh(size)); doc.text(l, x, y + lh(size) * 0.75); y += lh(size); }
  };
  const heading = text => {
    room(14);
    y += 3;
    font(12, 'bold');
    doc.text(pdfText(text), M, y + 4.5);
    doc.setDrawColor(...LINE); doc.setLineWidth(0.3); doc.line(M, y + 6.5, W - M, y + 6.5);
    y += 9;
  };

  // header
  font(18, 'bold'); doc.text('Session debrief', M, y + 6);
  font(10, 'bold', ALERT); doc.text(TRAINING_MARK, W - M, y + 6, { align: 'right' });
  y += 11;
  para(rec.scenario.title, 13, 'bold');
  y += 1.5;
  const sector = `${rec.sectorName} (${rec.sector})${rec.sectorBand ? `, ${rec.sectorBand}` : ''}`;
  const facts = [
    ['Country', o.countryName ? `${o.countryName} (${rec.country})` : rec.country], ['Sector', sector],
    ['Date', fmtSaved(rec.savedAt)], ['Seed', String(rec.seed)],
    ['Session', `${rec.scenario.duration} min, ${rec.scenario.difficulty} traffic${rec.completed ? '' : `, ended early at ${fmtT(rec.elapsedS)}`}`], ['Result', summary(rec).text],
    ['Trainee', rec.trainee || '—'], ['Instructor', rec.instructor || '—']
  ];
  for (let i = 0; i < facts.length; i += 2) {
    const row = facts.slice(i, i + 2), h = Math.max(...row.map(([, v]) => lines(v, CW / 2 - 26).length)) * lh(9.5);
    room(h + 1);
    row.forEach(([k, v], c) => {
      const x = M + c * (CW / 2);
      font(8, 'bold', MUTED); doc.text(k.toUpperCase(), x, y + 3.2);
      font(9.5); doc.text(lines(v, CW / 2 - 26), x + 24, y + 3.2);
    });
    y += h + 1;
  }

  const rv3 = upgradeRecord(rec); // ids (E, C, I, S) for the findings, also on older records

  heading('Objective');
  para(rec.scenario.objective);
  if (rec.scenario.criteria.length) {
    y += 2; para('Success criteria', 10, 'bold');
    for (const c of rec.scenario.criteria) para(`•  ${c}`, 10, 'normal', INK, M + 2, CW - 2);
  }

  // injects: one row each, wrapped cells, the header repeated on a new page
  heading(`Injects: ${summary(rec).met}/${summary(rec).graded} objectives met`);
  const cols = [['Time', 13], ['Inject', 34], ['Objective', 48], ['Result', 18], ['Measured', 20], ['Reason', 47]];
  const tableHead = () => {
    font(8, 'bold', MUTED);
    let x = M; for (const [t, w] of cols) { doc.text(t.toUpperCase(), x, y + 3); x += w; }
    doc.setDrawColor(...LINE); doc.line(M, y + 4.5, W - M, y + 4.5); y += 6;
  };
  if (!rec.injects.length) para('No injects in this scenario.', 10, 'italic', MUTED);
  else {
    tableHead();
    for (const i of rv3.injects) {
      const r = i.result, state = r ? r.state : i.status === 'fired' ? 'not graded' : 'not fired';
      const cells = [i.firedAt === null ? `${String(i.min).padStart(2, '0')}:00` : fmtT(i.firedAt), `${i.id}  ${i.label}${i.target ? ` · ${i.target}` : ''}`, i.objective, state, r && r.t !== null ? `${r.t} s` : '—', r ? r.reason : ''];
      const wrapped = cells.map((c, k) => lines(c, cols[k][1] - 2));
      const h = Math.max(...wrapped.map(w => w.length)) * lh(8.5) + 2;
      if (y + h > BOTTOM) { newPage(); tableHead(); }
      let x = M;
      wrapped.forEach((w, k) => {
        const color = k === 3 ? (state === 'met' ? OK : state === 'not met' ? ALERT : MUTED) : INK;
        font(8.5, k === 3 ? 'bold' : 'normal', color);
        doc.text(w, x, y + 3); x += cols[k][1];
      });
      y += h;
      doc.setDrawColor(...LINE); doc.line(M, y - 1, W - M, y - 1);
    }
  }

  // findings (src/findings.js): what they rest on, then the count per competency; no score
  const findings = findingsOf(rv3);
  heading(`Findings: ${findings.length || 'none'}`);
  para(`Each finding names the record entries it rests on: timeline events (E), clearances (C), injects (I) and STCA alerts (S).${rv3.alerts.length || rec.schemaVersion >= 3 ? '' : ' This record has no STCA alert log, so unresolved STCA alerts cannot be shown.'}`, 8.5, 'italic', MUTED);
  const fcols = [['Time', 13], ['Finding', 70], ['Measured', 24], ['Limit', 20], ['Competency', 34], ['Evidence', 19]];
  const fhead = () => {
    font(8, 'bold', MUTED);
    let x = M; for (const [t, w] of fcols) { doc.text(t.toUpperCase(), x, y + 3); x += w; }
    doc.setDrawColor(...LINE); doc.line(M, y + 4.5, W - M, y + 4.5); y += 6;
  };
  if (findings.length) fhead();
  for (const f of findings) {
    const cells = [fmtT(f.t), `${f.label}: ${f.text}`, quantity(f.measured), quantity(f.limit), f.competency, f.refs.join(' ')];
    const wrapped = cells.map((c, k) => lines(c, fcols[k][1] - 2)), h = Math.max(...wrapped.map(w => w.length)) * lh(8.5) + 2;
    if (y + h > BOTTOM) { newPage(); fhead(); }
    let x = M;
    wrapped.forEach((w, k) => { font(8.5, k === 1 ? 'normal' : k === 5 ? 'bold' : 'normal', k === 5 ? MUTED : INK); doc.text(w, x, y + 3); x += fcols[k][1]; });
    y += h;
    doc.setDrawColor(...LINE); doc.line(M, y - 1, W - M, y - 1);
  }
  y += 2; para('By competency', 10, 'bold');
  const ccols = [['Competency', 62], ['Findings', 82], ['Inject objectives', 36]];
  room(8); font(8, 'bold', MUTED); { let x = M; for (const [t, w] of ccols) { doc.text(t.toUpperCase(), x, y + 3); x += w; } } y += 5.5;
  for (const c of competencySummary(findings, rv3)) {
    const w = summaryWords(c), cells = w.status ? [c.name, w.status, ''] : [c.name, w.findings, w.objectives];
    const wrapped = cells.map((t, k) => lines(t, ccols[k][1] - 2)), h = Math.max(...wrapped.map(w => w.length)) * lh(8.5) + 1;
    room(h);
    let x = M; wrapped.forEach((w, k) => { font(8.5); doc.text(w, x, y + 3); x += ccols[k][1]; });
    y += h;
  }
  para('Counts from the findings and the inject grading only; no score.', 8, 'italic', MUTED);

  // the clearances the findings cite, and every STCA alert on our traffic (and any other one cited) with its response
  const cited = new Set(findings.flatMap(f => f.refs)), responses = new Map(alertResponses(rv3).map(x => [x.alert.id, x]));
  const cClr = rv3.clearances.filter(c => cited.has(c.id)), cAl = rv3.alerts.filter(a => a.ours || cited.has(a.id));
  if (cClr.length) {
    y += 2; para('Cited clearances', 10, 'bold');
    for (const c of cClr) para(`${c.id}  ${fmtT(c.t)}  ${c.cs} ${c.text} (${c.result})`, 8.5, 'normal', INK, M + 2, CW - 2);
  }
  if (cAl.length) {
    y += 2; para('STCA alerts on your traffic, with the response time', 10, 'bold');
    for (const a of cAl) { const x = responses.get(a.id); para(alertWords(a, x ? x.response : null, undefined, x ? x.from : a.t), 8.5, 'normal', INK, M + 2, CW - 2); }
  }

  heading('Debrief statistics');
  const stats = statRows({ ...rec.stats });
  for (let i = 0; i < stats.length; i += 3) {
    room(10);
    stats.slice(i, i + 3).forEach(([k, v, level], c) => {
      const x = M + c * (CW / 3);
      font(7.5, 'bold', MUTED); doc.text(pdfText(k).toUpperCase(), x, y + 3);
      font(11, 'bold', level === 'a' ? ALERT : level === 'w' ? WARN : INK); doc.text(pdfText(String(v)), x, y + 8);
    });
    y += 11;
  }

  heading('Event timeline');
  if (!rv3.timeline.length) para('No events.', 10, 'italic', MUTED);
  for (const e of rv3.timeline) {
    const color = e.cls === 'a' ? ALERT : e.cls === 'w' ? WARN : e.cls === 'ok' ? OK : INK;
    const w = lines(e.text, CW - 28);
    room(w.length * lh(8.5));
    font(8.5, 'bold', MUTED); doc.text(fmtT(e.t), M, y + 3);
    font(8, 'normal', MUTED); doc.text(e.id, M + 14, y + 3);
    font(8.5, 'normal', color); doc.text(w, M + 28, y + 3);
    y += w.length * lh(8.5);
  }

  heading('Radar snapshots');
  if (!rec.snapshots.length) para('No snapshots: none were taken in this session.', 10, 'italic', MUTED);
  for (const s of rec.snapshots) {
    const iw = CW, ih = Math.min(120, (iw * s.h) / s.w), w = (ih * s.w) / s.h;
    room(ih + 9);
    font(9, 'bold'); doc.text(pdfText(`${fmtT(s.t)}  ${s.label}`), M, y + 3.5);
    doc.addImage(s.image, 'JPEG', M, y + 5, w, ih);
    y += ih + 9;
  }

  // the AI debrief as the instructor approved it: accepted and edited items only, never a pending or deleted one
  printApproved(rec.aiDebrief, { heading, para, room, gap: d => { y += d; } });

  heading('Instructor remarks');
  para(rec.remarks.trim() || 'No remarks.', 10, rec.remarks.trim() ? 'normal' : 'italic', rec.remarks.trim() ? INK : MUTED);

  // signatures, kept together
  room(34);
  y += 8;
  [['Trainee', rec.trainee], ['Instructor', rec.instructor]].forEach(([role, name], c) => {
    const x = M + c * (CW / 2 + 5), w = CW / 2 - 5;
    doc.setDrawColor(...INK); doc.setLineWidth(0.3); doc.line(x, y + 12, x + w, y + 12);
    font(9, 'bold'); doc.text(pdfText(`${role}${name ? `: ${name}` : ''}`), x, y + 17);
    font(8.5, 'normal', MUTED); doc.text('Signature and date', x, y + 21.5);
  });

  /** Optional progress summary (src/progress.js) for the trainee, on its own page. */
  function progressPages(p) {
    const RECENT = 12, recent = p.series.slice(-RECENT), day = iso => iso.slice(5, 10);
    newPage();
    font(16, 'bold'); doc.text(pdfText(`Progress: ${p.trainee || 'no trainee name'}`), M, y + 6);
    y += 10;
    para(`${p.sessions} session${p.sessions > 1 ? 's' : ''}, ${p.from.slice(0, 10)} to ${p.to.slice(0, 10)}. A trend compares the met rate over the last 5 sessions.`, 9.5, 'normal', MUTED);

    heading('Weakest objectives');
    if (!p.weakest.length) para('None yet: each objective needs at least two sessions, and those met every time are not listed.', 10, 'italic', MUTED);
    p.weakest.forEach((w, k) => para(`${k + 1}.  ${w.text}`, 10, 'normal', INK, M + 2, CW - 2));

    // one row per objective: sessions, met, median, trend, and the last 5 sessions as squares
    const squares = (last, x) => last.forEach((s, k) => {
      doc.setFillColor(...(s.met === s.graded ? OK : s.met ? WARN : ALERT));
      doc.rect(x + k * 4.5, y + 0.6, 3.4, 3.4, 'F');
    });
    const table = (title, rows) => {
      heading(title);
      const cols = [['Objective', 74], ['Sessions', 18], ['Met', 22], ['Median', 18], ['Trend', 24], ['Last 5', 24]];
      font(8, 'bold', MUTED); let x = M; for (const [t, w] of cols) { doc.text(t.toUpperCase(), x, y + 3); x += w; }
      y += 5.5;
      for (const r of rows) {
        room(6);
        font(8.5); x = M;
        [r.label, String(r.sessions), r.rate === null ? '—' : `${r.met}/${r.graded} (${Math.round(r.rate * 100)}%)`, r.medianS === null || r.medianS === undefined ? '—' : `${Math.round(r.medianS)} s`, r.trend || '—']
          .forEach((t, k) => { doc.text(pdfText(t), x, y + 3.5); x += cols[k][1]; });
        squares(r.last, x);
        y += 5.5;
      }
      font(7.5, 'normal', MUTED); doc.text('Squares: green met, amber partly met, red not met; oldest on the left.', M, y + 3); y += 5;
    };
    if (p.injects.length) table('Injects', p.injects.map(i => ({ ...i, sessions: i.seen })));
    table('Every session', p.standing.map(s => ({ ...s, medianS: null })));

    // separation and routine: small bar charts over the last sessions, one measure each (one axis)
    const TOP = 9; // title, then room for the value above the tallest mark
    const bars = (title, values, x, w, h) => {
      const max = Math.max(1, ...values), bw = Math.min(8, (w - 2) / values.length - 1.5), base = y + TOP + h;
      font(8.5, 'bold'); doc.text(pdfText(title), x, y + 3);
      doc.setDrawColor(...LINE); doc.setLineWidth(0.2); doc.line(x, base, x + w, base);
      values.forEach((v, k) => {
        const bx = x + 1 + k * (bw + 1.5), bh = (v / max) * h;
        if (v > 0) { doc.setFillColor(...INK); doc.rect(bx, base - bh, bw, bh, 'F'); }
        font(6.5, 'normal', MUTED); doc.text(String(v), bx + bw / 2, base - bh - 1, { align: 'center' });
      });
    };
    // closest pair: a point per session where separation was lost, against the 5 NM minimum;
    // sessions without a loss sit on the 5 NM line as open circles (the pair stayed at 5 NM or more)
    const closest = (title, values, x, w, h) => {
      const max = Math.max(5, ...values.filter(v => v !== null)), base = y + TOP + h, step = (w - 4) / Math.max(1, values.length);
      const py = v => base - (v / max) * h;
      font(8.5, 'bold'); doc.text(pdfText(title), x, y + 3);
      doc.setDrawColor(...LINE); doc.setLineWidth(0.2); doc.line(x, base, x + w, base);
      doc.setLineDashPattern([1, 1], 0); doc.line(x, py(5), x + w, py(5)); doc.setLineDashPattern([], 0);
      font(6.5, 'normal', MUTED); doc.text('5 NM', x + w, py(5) - 1, { align: 'right' });
      values.forEach((v, k) => {
        const cx = x + 2 + step * (k + 0.5);
        doc.setDrawColor(...INK); doc.setFillColor(...INK); doc.setLineWidth(0.3);
        if (v === null) { doc.circle(cx, py(5), 1, 'S'); return; }
        doc.circle(cx, py(v), 1, 'F');
        font(6.5, 'normal', MUTED); doc.text(v.toFixed(1), cx, py(v) - 2, { align: 'center' });
      });
    };
    const chartRow = (charts, h = 22) => {
      room(h + TOP + 10);
      const w = (CW - (charts.length - 1) * 6) / charts.length;
      charts.forEach((c, k) => (c[2] || bars)(c[0], c[1], M + k * (w + 6), w, h));
      y += h + TOP + 3;
      font(6.5, 'normal', MUTED);
      doc.text(`Sessions ${day(recent[0].savedAt)} to ${day(recent[recent.length - 1].savedAt)}, oldest on the left${p.series.length > RECENT ? ` (last ${RECENT})` : ''}.`, M, y + 2);
      y += 5;
    };
    heading('Separation');
    chartRow([
      ['Losses of separation per session', recent.map(s => s.los)],
      ['Closest pair (NM); open circle: no loss of separation', recent.map(s => s.minSep), closest]
    ]);
    heading('Sector routine');
    chartRow([
      ['Late assumes', recent.map(s => s.lateAssume)],
      ['Late transfers', recent.map(s => s.lateXfer)],
      ['Wrong exit levels', recent.map(s => s.wrongXfl)]
    ]);
  }

  if (o.progress && o.progress.sessions) progressPages(o.progress);

  return markPages(doc);
}

/** Every page: the training mark and the page number. */
function markPages(doc) {
  const n = doc.getNumberOfPages();
  for (let p = 1; p <= n; p++) {
    doc.setPage(p);
    doc.setDrawColor(...LINE); doc.setLineWidth(0.2); doc.line(M, H - 12, W - M, H - 12);
    doc.setFont('helvetica', 'bold'); doc.setFontSize(7.5); doc.setTextColor(...ALERT); doc.text(TRAINING_MARK, M, H - 8);
    doc.setFont('helvetica', 'normal'); doc.setTextColor(...MUTED); doc.text(`ATC Scenario Generator · page ${p} of ${n}`, W - M, H - 8, { align: 'right' });
  }
  return doc;
}

/**
 * The exercise brief (src/exercise.js) as a PDF: the same sections as the brief view.
 * @param b  a brief from exerciseBrief
 * @param o  { compress (default true) }
 */
export function buildBriefPdf(b, o = {}) {
  const doc = new jsPDF({ unit: 'mm', format: 'a4', compress: o.compress !== false });
  doc.setProperties({ title: pdfText(`Exercise brief: ${b.title}`), subject: TRAINING_MARK, creator: 'ATC Scenario Generator' });
  let y = M;
  const font = (size, style = 'normal', color = INK) => { doc.setFont('helvetica', style); doc.setFontSize(size); doc.setTextColor(...color); };
  const lh = size => size * 0.3528 * 1.3;
  const room = h => { if (y + h > BOTTOM) { doc.addPage(); y = M; } };
  const lines = (text, width) => doc.splitTextToSize(pdfText(text), width);
  const para = (text, size = 10, style = 'normal', color = INK, x = M, width = CW) => {
    font(size, style, color);
    for (const l of lines(text, width)) { room(lh(size)); doc.text(l, x, y + lh(size) * 0.75); y += lh(size); }
  };
  const heading = text => {
    room(14); y += 3; font(12, 'bold'); doc.text(pdfText(text), M, y + 4.5);
    doc.setDrawColor(...LINE); doc.setLineWidth(0.3); doc.line(M, y + 6.5, W - M, y + 6.5); y += 9;
  };
  const mmss = min => `${String(min).padStart(2, '0')}:00`;

  font(18, 'bold'); doc.text('Exercise brief', M, y + 6);
  font(10, 'bold', ALERT); doc.text(TRAINING_MARK, W - M, y + 6, { align: 'right' });
  y += 11;
  para(b.title, 13, 'bold');
  y += 1.5;
  const facts = [
    ['Country', b.countryName ? `${b.countryName} (${b.country})` : b.country || '—'], ['Sector', `${b.sectorName} (${b.sector})`],
    ['Band', b.band || 'all levels'], ['Seed', String(b.seed)],
    ['Session', `${b.duration} min, ${b.difficulty} traffic`], ['Traffic', `${b.flights} flights in the sector, peak ${b.peak.count} at ${mmss(b.peak.min)}`]
  ];
  for (let i = 0; i < facts.length; i += 2) {
    const row = facts.slice(i, i + 2), h = Math.max(...row.map(([, v]) => lines(v, CW / 2 - 26).length)) * lh(9.5);
    room(h + 1);
    row.forEach(([k, v], c) => {
      const x = M + c * (CW / 2);
      font(8, 'bold', MUTED); doc.text(k.toUpperCase(), x, y + 3.2);
      font(9.5); doc.text(lines(v, CW / 2 - 26), x + 24, y + 3.2);
    });
    y += h + 1;
  }
  para(`Built from a run of the session with no controller input: conflicts are not solved and no clearances are given. Load limit ${b.settings.loadLimit} flights a minute; near the peak: within ${b.settings.peakWindowMin} min.`, 8.5, 'italic', MUTED);

  // the narrative drafted by Claude, as the instructor approved it; left out if the scenario changed since
  printApproved(o.ai || null, { heading, para, room, gap: d => { y += d; } }, {
    what: 'section', stale: o.ai && o.aiStale ? 'The AI-drafted narrative is left out: it was drafted for an earlier version of this scenario. Draft it again in the app.' : null
  });

  heading(`Warnings: ${b.warnings.length || 'none'}`);
  if (!b.warnings.length) para('None.', 10, 'italic', MUTED);
  for (const w of b.warnings) para(`•  ${w.text}`, 10, 'normal', WARN, M + 2, CW - 2);

  heading('Objective');
  para(b.objective);
  if (b.objectives.length) {
    y += 2; para('Inject objectives', 10, 'bold');
    for (const ob of b.objectives) para(`•  ${ob.label}${ob.injects > 1 ? ` (x${ob.injects})` : ''}: ${ob.text}`, 10, 'normal', INK, M + 2, CW - 2);
  }

  heading(`Hints: ${b.hints.length || 'none'}`);
  para('Words in the objective or criteria that suggest an inject the scenario does not have (a keyword match).', 8.5, 'italic', MUTED);
  for (const h of b.hints) para(`•  "${h.word}" in "${h.in}": no ${h.types.map(t => TYPES[t]).join(' or ')} inject.`, 10, 'normal', INK, M + 2, CW - 2);

  heading('Competencies');
  for (const c of b.competencies) para(`•  ${c.name}: ${!c.observed ? 'not observed by the simulator' : c.types.length ? c.types.map(t => TYPES[t]).join(', ') : 'no inject in this scenario'}`, 10, 'normal', c.observed && c.types.length ? INK : MUTED, M + 2, CW - 2);
  para('ICAO ATCO competency framework (PANS-TRG, Doc 9868), names only, as in 2016/2017; the 2022 edition may differ. Which injects exercise which competency is this simulator\'s mapping.', 8.5, 'italic', MUTED);

  // traffic profile: a bar a minute, climbing/descending at the bottom, the load limit dashed
  heading('Traffic profile');
  const ch = 34, top = 6, n = b.traffic.length, max = Math.max(1, b.settings.loadLimit, ...b.traffic.map(m => m.count));
  room(ch + top + 18);
  const base = y + top + ch, slot = CW / n, bw = Math.max(0.6, slot - 0.8), py = v => base - (v / max) * ch;
  doc.setDrawColor(...LINE); doc.setLineWidth(0.2); doc.line(M, base, W - M, base);
  b.traffic.forEach((m, k) => {
    const x = M + k * slot + (slot - bw) / 2, vh = (m.vertical / max) * ch, th = (m.count / max) * ch;
    if (m.vertical) { doc.setFillColor(...INK); doc.rect(x, base - vh, bw, vh, 'F'); }
    if (m.count > m.vertical) { doc.setFillColor(...LINE); doc.rect(x, base - th, bw, th - vh - (m.vertical ? 0.3 : 0), 'F'); }
    if (m.min % 5 === 0) { font(6.5, 'normal', MUTED); doc.text(String(m.min), x + bw / 2, base + 3, { align: 'center' }); }
  });
  doc.setDrawColor(...MUTED); doc.setLineDashPattern([1, 1], 0); doc.line(M, py(b.settings.loadLimit), W - M, py(b.settings.loadLimit)); doc.setLineDashPattern([], 0);
  font(7, 'bold'); doc.text(String(b.peak.count), M + (b.peak.min + 0.5) * slot, py(b.peak.count) - 1, { align: 'center' });
  doc.setFillColor(...WARN);
  for (const i of b.injects) { const x = M + (i.min + 0.5) * slot; doc.triangle(x, base + 4.5, x - 1.2, base + 6.6, x + 1.2, base + 6.6, 'F'); }
  y = base + 9;
  font(7, 'normal', MUTED);
  doc.text(pdfText(`Flights in the sector per minute. Dark: expected vertical movements (from requested and exit levels); light: level. Dashed line: load limit ${b.settings.loadLimit}. Amber marks: injects. Minutes along the axis.`), M, y + 2);
  y += 6;

  heading('Events timeline');
  for (const e of b.events) {
    const w = lines(e.text, CW - 16), color = e.kind === 'los' ? ALERT : e.kind === 'stca' || e.kind === 'inject' ? WARN : INK;
    room(w.length * lh(8.5));
    font(8.5, 'bold', MUTED); doc.text(fmtT(e.t), M, y + 3);
    font(8.5, 'normal', color); doc.text(w, M + 16, y + 3);
    y += w.length * lh(8.5);
  }

  heading('Expected controller actions');
  if (!b.injects.length) para('No injects in this scenario.', 10, 'italic', MUTED);
  const cols = [['Time', 13], ['Inject', 38], ['Expected action', 72], ['Measured by', 57]];
  const tableHead = () => {
    font(8, 'bold', MUTED);
    let x = M; for (const [t, w] of cols) { doc.text(t.toUpperCase(), x, y + 3); x += w; }
    doc.setDrawColor(...LINE); doc.line(M, y + 4.5, W - M, y + 4.5); y += 6;
  };
  if (b.injects.length) tableHead();
  for (const i of b.injects) {
    const cells = [mmss(i.min), `${i.label}${i.target ? ` · ${i.target}` : ' · nothing to act on'}${i.nearPeak ? ' (near the peak)' : ''}`, i.action, i.objective];
    const wrapped = cells.map((c, k) => lines(c, cols[k][1] - 2)), h = Math.max(...wrapped.map(w => w.length)) * lh(8.5) + 2;
    if (y + h > BOTTOM) { doc.addPage(); y = M; tableHead(); }
    let x = M;
    wrapped.forEach((w, k) => { font(8.5, 'normal', k === 1 && !i.target ? WARN : INK); doc.text(w, x, y + 3); x += cols[k][1]; });
    y += h;
    doc.setDrawColor(...LINE); doc.line(M, y - 1, W - M, y - 1);
  }

  heading('Assessment criteria');
  if (!b.criteria.length) para('No criteria in this scenario.', 10, 'italic', MUTED);
  for (const c of b.criteria) para(`•  ${c}`, 10, 'normal', INK, M + 2, CW - 2);
  return markPages(doc);
}
