import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import RO from '../../data/RO/index.js';
import { loadCountry } from '../../src/country.js';
import { validateRecord, statRows, debriefOf } from '../../src/records.js';
import { buildDebriefPdf, pdfText, TRAINING_MARK } from '../../src/pdf.js';
import { progressOf } from '../../src/progress.js';
import { findingsOf, competencySummary, quantity } from '../../src/findings.js';
import { fmtT } from '../../src/geo.js';

// A real session record exported from the app (RO ARGES, 20 min, seed 4127), with three of its
// radar snapshots re-encoded at 240 px to keep the file small, and instructor remarks added.
const fixture = JSON.parse(fs.readFileSync(new URL('../fixtures/session-record.json', import.meta.url), 'utf8'));
const countries = { RO: loadCountry(RO) };
/** The PDF uncompressed, so its text can be searched: jsPDF writes each line as "(text) Tj". */
const pdf = (rec, o = {}) => {
  const doc = buildDebriefPdf(rec, { compress: false, countryName: 'Romania', ...o });
  return { doc, out: doc.output(), pages: doc.getNumberOfPages() };
};
// WinAnsi bytes jsPDF writes for characters above Latin-1
const WINANSI = { '\x80': '€', '\x91': '‘', '\x92': '’', '\x93': '“', '\x94': '”', '\x95': '•', '\x96': '–', '\x97': '—' };
/** All text the PDF shows, lines joined by spaces (wrapping splits at spaces, so wrapped text reads back whole). */
const textOf = out => [...out.matchAll(/\(((?:\\.|[^\\)])*)\) Tj/g)].map(m => m[1].replace(/\\(.)/g, '$1').replace(/[\x80-\x9f]/g, c => WINANSI[c] || c)).join(' ');
const has = (out, text) => textOf(out).includes(pdfText(text));
const count = (out, re) => (out.match(re) || []).length;

describe('the fixture record', () => {
  it('is a valid version 2 record with snapshots of injects and a loss of separation', () => {
    expect(validateRecord(fixture, countries).ok).toBe(true);
    expect(fixture.snapshots.map(s => s.kind)).toEqual(['inject', 'los', 'inject']);
  });
});

describe('PDF debrief', () => {
  const { doc, out, pages } = pdf(fixture);

  it('is a PDF of a stable number of A4 pages, every page marked as a training aid with its page number', () => {
    expect(out.startsWith('%PDF-')).toBe(true);
    expect(pages).toBe(5); // header, injects, findings, stats and timeline; three snapshots; remarks and signatures
    expect(doc.internal.pageSize.getWidth()).toBeCloseTo(210, 0);
    expect(count(out, /\(Training aid, not an official assessment\) Tj/g)).toBe(pages + 1); // each footer, and the header
    for (let p = 1; p <= pages; p++) expect(has(out, `ATC Scenario Generator · page ${p} of ${pages}`), `page ${p}`).toBe(true);
  });
  it('header: scenario title, country, sector, date, seed, trainee and instructor', () => {
    for (const t of ['Session debrief', fixture.scenario.title, 'Romania (RO)', 'ARGES (ARG)', '2026-11-10 14:32 UTC', String(fixture.seed), 'Ana Pop', 'I. Ionescu', '20 min, intermediate traffic']) expect(has(out, t), t).toBe(true);
  });
  it('the objective and every success criterion', () => {
    expect(has(out, fixture.scenario.objective)).toBe(true);
    for (const c of fixture.scenario.criteria) expect(has(out, `•  ${c}`), c).toBe(true);
  });
  it('every inject with its objective, result, measured time and reason', () => {
    for (const i of fixture.injects) {
      expect(has(out, `${i.label}${i.target ? ` · ${i.target}` : ''}`), i.label).toBe(true);
      expect(has(out, i.objective), i.objective).toBe(true);
      if (i.result) expect(has(out, i.result.reason), i.result.reason).toBe(true);
      if (i.result) expect(has(out, i.result.state), i.result.state).toBe(true);
      if (i.result && i.result.t !== null) expect(has(out, `${i.result.t} s`)).toBe(true);
    }
  });
  it('the debrief statistics', () => {
    for (const [k, v] of statRows(debriefOf(fixture))) {
      expect(has(out, k.toUpperCase()), k).toBe(true);
      expect(has(out, String(v)), `${k} ${v}`).toBe(true);
    }
  });
  it('the event timeline', () => {
    for (const e of fixture.timeline) {
      expect(has(out, fmtT(e.t)), e.text).toBe(true);
      expect(has(out, e.text), e.text).toBe(true);
    }
  });
  it('one image per radar snapshot, each with its time and label', () => {
    expect(count(out, /\/Subtype \/Image/g)).toBe(fixture.snapshots.length);
    for (const s of fixture.snapshots) expect(has(out, `${fmtT(s.t)}  ${s.label}`), s.label).toBe(true);
  });
  it('the instructor remarks (accents outside the PDF fonts dropped) and signature lines for both', () => {
    expect(has(out, fixture.remarks)).toBe(true);
    expect(textOf(out)).toContain('Stefan to repeat with the same seed.');
    expect(has(out, 'Trainee: Ana Pop') && has(out, 'Instructor: I. Ionescu')).toBe(true);
    expect(count(out, /\(Signature and date\) Tj/g)).toBe(2);
  });
  it('compressed by default, and smaller', () => {
    const z = buildDebriefPdf(fixture).output();
    expect(z.length).toBeLessThan(out.length);
    expect(z).not.toContain('(Signature and date) Tj');
  });
});

describe('records without the optional parts', () => {
  it('no injects, snapshots, remarks or names: each section says so', () => {
    const rec = { ...fixture, injects: [], snapshots: [], timeline: [], remarks: '  ', trainee: '', instructor: '', completed: false, elapsedS: 600, sectorBand: 'FL245-FL660' };
    const { out, pages } = pdf(rec, { countryName: undefined });
    for (const t of ['No injects in this scenario.', 'No events.', 'No snapshots: none were taken in this session.', 'No remarks.', 'Trainee', 'Instructor', '20 min, intermediate traffic, ended early at 10:00', 'ARGES (ARG), FL245-FL660', 'RO']) expect(has(out, t), t).toBe(true);
    expect(pages).toBe(2);
    expect(has(out, 'Findings: none')).toBe(true);
    expect(count(out, /\/Subtype \/Image/g)).toBe(0);
  });
  it('a long timeline and many snapshots break across pages', () => {
    const rec = { ...fixture, timeline: Array.from({ length: 200 }, (_, i) => ({ t: i * 5, text: `Event ${i}`, cls: ['', 'a', 'w', 'ok'][i % 4] })), snapshots: Array(12).fill(fixture.snapshots[0]) };
    const { out, pages } = pdf(rec);
    expect(pages).toBeGreaterThan(8);
    expect(has(out, 'Event 199')).toBe(true);
    expect(has(out, `ATC Scenario Generator · page ${pages} of ${pages}`)).toBe(true);
  });
  it('an inject table longer than a page repeats its header', () => {
    const rec = { ...fixture, injects: Array(30).fill(fixture.injects[0]) };
    const { out } = pdf(rec);
    expect(count(out, /\(MEASURED\) Tj/g)).toBeGreaterThanOrEqual(2);
  });
});

describe('text for the PDF fonts', () => {
  it('keeps Latin-1 and WinAnsi, drops other accents, replaces what is left', () => {
    expect(pdfText('BUCUREȘTI · Ștefan Țăran — Győr, Zürich “ok” €5')).toBe('BUCURESTI · Stefan Taran — Gyor, Zürich “ok” €5');
    expect(pdfText('Ж → ✓')).toBe('? ? ?');
    expect(pdfText(null)).toBe('');
  });
});

describe('licence notices in the page', () => {
  // the minifier drops jsPDF's licence comment, so index.html carries it (and the font licences) itself
  const read = p => fs.readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');
  const html = read('index.html');
  it("index.html has jsPDF's MIT licence for the installed version", () => {
    expect(html).toContain(read('node_modules/jspdf/LICENSE').trim());
    expect(html).toContain(`jsPDF ${JSON.parse(read('node_modules/jspdf/package.json')).version} (https://github.com/parallax/jsPDF)`);
  });
  it('and the copyright lines and the SIL Open Font License of both fonts', () => {
    expect(html).toContain('Copyright 2017 The Barlow Project Authors');
    expect(html).toContain('Copyright 2017 IBM Corp.');
    expect(html).toContain(read('src/fonts/OFL-IBMPlexMono.txt').split('\n').slice(2).join('\n').trim());
  });
});

describe('optional progress page', () => {
  const records = JSON.parse(fs.readFileSync(new URL('../fixtures/progress-records.json', import.meta.url), 'utf8'));
  const progress = progressOf(records, 'Ana Pop');
  const { out, pages } = pdf(fixture, { progress });

  it('adds a page with the trainee, the weakest objectives and every objective', () => {
    expect(pages).toBe(6); // the five debrief pages, then progress
    for (const t of ['Progress: ANA POP', '6 sessions, 2026-11-01 to 2026-11-06.', 'Weakest objectives', 'Injects', 'Every session', 'Separation', 'Sector routine', 'Losses of separation per session', 'Closest pair (NM); open circle: no loss of separation', 'Late assumes', 'Late transfers', 'Wrong exit levels', 'ATC Scenario Generator · page 6 of 6']) expect(has(out, t), t).toBe(true);
    progress.weakest.forEach((w, k) => expect(has(out, `${k + 1}.  ${w.text}`), w.label).toBe(true));
    for (const i of [...progress.injects, ...progress.standing]) expect(has(out, i.label), i.label).toBe(true);
    expect(has(out, '3/6 (50%)') && has(out, 'declining') && has(out, '45 s')).toBe(true);
  });
  it('the training mark is on the progress page too', () => {
    expect(count(out, /\(Training aid, not an official assessment\) Tj/g)).toBe(pages + 1);
  });
  it('no page without the option, or for a trainee with no sessions', () => {
    expect(pdf(fixture).pages).toBe(5);
    expect(pdf(fixture, { progress: progressOf(records, 'Nobody') }).pages).toBe(5);
  });
  it('a trainee with one session: no weakest objectives yet, and it says so', () => {
    const { out: o } = pdf(fixture, { progress: progressOf(records, 'Ion Rusu') });
    expect(has(o, 'None yet: each objective needs at least two sessions, and those met every time are not listed.')).toBe(true);
    expect(has(o, '1 session, 2026-11-03 to 2026-11-03.')).toBe(true);
  });
});

describe('findings section', () => {
  const rec = JSON.parse(fs.readFileSync(new URL('../fixtures/findings-record.json', import.meta.url), 'utf8'));
  const { out } = pdf(rec), F = findingsOf(rec);

  it('every finding with its time, measured value, limit, competency and the ids it rests on', () => {
    expect(has(out, 'Findings: 14')).toBe(true);
    for (const f of F) {
      for (const t of [fmtT(f.t), f.refs.join(' '), f.competency.split(' ')[0]]) expect(has(out, t), `${f.id}: ${t}`).toBe(true);
      if (f.measured) expect(has(out, quantity(f.measured)), `${f.id} measured`).toBe(true);
      expect(has(out, `${f.label}:`), f.id).toBe(true);
    }
    expect(has(out, '0.08 NM / 300 ft') && has(out, 'FL340') && has(out, 'FL110')).toBe(true);
  });
  it('the count per competency, with no score', () => {
    expect(has(out, 'By competency')).toBe(true);
    for (const c of competencySummary(F, rec)) expect(has(out, c.name), c.name).toBe(true);
    expect(has(out, '3 findings (late assume 2, late response 1)')).toBe(true);
    expect(has(out, '0 met, 1 not met, 1 not graded')).toBe(true);
    expect(count(out, /\(not observed by the simulator\) Tj/g)).toBe(2);
    expect(has(out, 'Problem Solving & Decision Making')).toBe(true);
    expect(has(out, 'Counts from the findings and the inject grading only; no score.')).toBe(true);
    expect(out).not.toMatch(/score:|%\) Tj/);
  });
  it('every id a finding cites can be found in the PDF: events and injects where they are listed, clearances and alerts cited below the findings', () => {
    for (const id of new Set(F.flatMap(f => f.refs))) expect(has(out, id), id).toBe(true);
    expect(has(out, 'Cited clearances')).toBe(true);
    expect(has(out, 'C2  01:15  THY2799 climb FL360 (blocked)')).toBe(true);
  });
  it('every STCA alert on our traffic with its response time, also within the limit; others only when cited', () => {
    expect(has(out, 'STCA alerts on your traffic, with the response time')).toBe(true);
    for (const t of [
      'S1  ROT344 / UAE1839: from 01:00 to 05:44; first clearance after 40 s (C4 UAE1839 descend FL300), within 60 s; separation lost 03:01, closest 0.08 NM / 300 ft',
      'S2  KLM5 / AUA7: from 05:00 to 05:30; no clearance to either aircraft',
      'S3  THY2536 / WZZ605: from 08:20 to 10:20; first clearance after 10 s (C7 THY2536 climb FL370), within 60 s',
      'S6  BAW10 / SWR20: from 17:40 to the end of the session; first clearance after 70 s (C10 SWR20 turn heading 200), over 60 s',
      'S7  KLM88 / TAP77: from 18:20 to the end of the session; first clearance after 45 s (C13 KLM88 turn heading 090), counted from 19:10 (first on your frequency), within 60 s'
    ]) expect(has(out, t), t).toBe(true);
    expect(has(out, 'S4  ')).toBe(false); // not our traffic, not cited
  });
  it('a version 2 record says it has no STCA alert log', () => {
    expect(has(pdf(fixture).out, 'This record has no STCA alert log, so unresolved STCA alerts cannot be shown.')).toBe(true);
    expect(has(out, 'no STCA alert log')).toBe(false);
  });
});

