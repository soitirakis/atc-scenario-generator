#!/usr/bin/env node
// AIRAC update. Downloads ENR 4.1 and the ENR 4.4 significant points for an
// eAIP edition, parses them, and reports what changed against data/<CODE>.
// Nothing is written unless --write is given.
//
//   npm run airac                                  # Romania, current cycle, report only
//   npm run airac -- --edition 2026-10-29          # a specific eAIP edition
//   npm run airac -- --write                       # apply coordinate/role changes and add new points
//   npm run airac -- --status-file status.json     # also write the result as JSON (the weekly workflow reads it)
//
// Romania: ROMATSA eAIP PDFs (ENR 4.1, ENR 4.4, ENR 5.2), a new edition every AIRAC cycle.
// Hungary is withdrawn pending HungaroControl's written consent (AIP Hungary GEN 0.1), so this
// script does not download its eAIP. Its HTML parsers stay in airac-lib.mjs, tested on synthetic fixtures.
//
// Sector polygons are updated by hand (see README).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseEnr44, parseEnr41, parseLrEnr52, diffPoints, diffNavaids, diffAreas, airacDates, pageAmdt, amdtLabel, closedGateCheck } from './airac-lib.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const arg = name => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : null; };
const code = (arg('--country') || 'RO').toUpperCase();
const write = args.includes('--write');
const statusFile = arg('--status-file');
/** The result for --status-file: published (false when the edition is not on the eAIP yet), and what differs from data/<CODE>. */
const status = o => { if (statusFile) fs.writeFileSync(statusFile, JSON.stringify(o, null, 2) + '\n'); };
const today = arg('--date') || new Date().toISOString().slice(0, 10);

async function download(url, local) {
  if (fs.existsSync(local)) return;
  process.stdout.write(`Downloading ${url} … `);
  const res = await fetch(url);
  if (res.status === 404) throw Object.assign(new Error(`HTTP 404 for ${url}: this edition is not published on the eAIP yet.`), { unpublished: true });
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}. Is this a published eAIP edition?`);
  fs.mkdirSync(path.dirname(local), { recursive: true });
  fs.writeFileSync(local, Buffer.from(await res.arrayBuffer()));
  console.log('ok');
}

async function pdfText(local) {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const doc = await pdfjs.getDocument({ data: new Uint8Array(fs.readFileSync(local)), useSystemFonts: true }).promise;
  let text = '';
  const amdts = [];
  for (let i = 1; i <= doc.numPages; i++) {
    const page = await doc.getPage(i);
    const tc = await page.getTextContent();
    const t = tc.items.map(it => it.str + (it.hasEOL ? '\n' : ' ')).join('') + '\n';
    text += t;
    amdts.push(pageAmdt(t));
  }
  return { text, amdt: amdtLabel(amdts) };
}

const COUNTRIES = {
  RO: {
    cache: ed => path.join(root, '.airac-cache', ed),
    async edition() { return { edition: arg('--edition') || airacDates(new Date(today))[0] }; },
    async fetch(ed, cache) {
      const base = `https://aisro.ro/aip/${ed}/DOCS/AIP/ENR/ENR4`;
      await download(`${base}/LR_ENR_4_1_en.pdf`, path.join(cache, 'ENR_4_1.pdf'));
      await download(`${base}/LR_ENR_4_4_en.pdf`, path.join(cache, 'ENR_4_4.pdf'));
      await download(`https://aisro.ro/aip/${ed}/DOCS/AIP/ENR/ENR5/LR_ENR_5_2_en.pdf`, path.join(cache, 'ENR_5_2.pdf'));
      const [enr41, enr44, enr52] = await Promise.all(['ENR_4_1', 'ENR_4_4', 'ENR_5_2'].map(n => pdfText(path.join(cache, n + '.pdf'))));
      return { points: parseEnr44(enr44.text), navaids: parseEnr41(enr41.text), areas: parseLrEnr52(enr52.text), amdt: { enr41: enr41.amdt, enr44: enr44.amdt } };
    },
    areasSource: ed => ({ doc: 'ENR 5.2 Military exercise and training areas', edition: ed, url: `https://aisro.ro/aip/${ed}/DOCS/AIP/ENR/ENR5/LR_ENR_5_2_en.pdf` }),
    min: { points: 100, navaids: 10, areas: 100 },
    addRoles: ['E', 'X', 'EX'],
    updateMeta(meta, ed, amdt) {
      const old = meta.airac.edition;
      meta.airac.edition = ed.edition;
      for (const k of ['enr41', 'enr44']) if (amdt[k]) meta.airac[k] = amdt[k];
      for (const s of meta.sources) s.url = s.url.split(`/aip/${old}/`).join(`/aip/${ed.edition}/`);
    }
  }
};

if (code === 'HU') { console.error('Hungary is withdrawn pending written permission from HungaroControl (AIP Hungary GEN 0.1), so its eAIP is not downloaded.'); process.exit(1); }
const K = COUNTRIES[code];
if (!K) { console.error(`Unknown --country ${code}. Known: ${Object.keys(COUNTRIES).join(', ')}`); process.exit(1); }
const dataDir = path.join(root, 'data', code);
const readJSON = f => JSON.parse(fs.readFileSync(path.join(dataDir, f), 'utf8'));
const writeJSON = (f, o) => fs.writeFileSync(path.join(dataDir, f), JSON.stringify(o, null, 2) + '\n');

function print(title, d) {
  console.log(`\n${title}: ${d.changed.length} changed, ${d.removed.length} removed, ${d.added.length} new`);
  for (const c of d.changed) console.log('  ~', JSON.stringify(c));
  for (const r of d.removed) console.log('  -', r.id, '(no longer in the AIP)');
  for (const a of d.added) console.log('  +', a.id, a.pos, a.role || '');
}

let ed, parsedPts, parsedNav, parsedAreas, amdt;
const meta0 = readJSON('meta.json');
try {
  ed = await K.edition();
  ({ points: parsedPts, navaids: parsedNav, areas: parsedAreas, amdt } = await K.fetch(ed.edition, K.cache(ed.edition)));
} catch (e) {
  console.error(e.message);
  if (e.unpublished) { status({ country: code, edition: ed.edition, published: false, dataEdition: meta0.airac.edition }); process.exit(3); }
  process.exit(1);
}
console.log(`${code} eAIP edition ${ed.edition}${ed.amdt ? ` (AIRAC AMDT ${ed.amdt})` : ''}: parsed ${parsedPts.length} significant points, ${parsedNav.length} VOR stations, ${parsedAreas.length} military areas. data/${code} is on ${meta0.airac.edition}.`);
if (parsedPts.length < K.min.points || parsedNav.length < K.min.navaids || parsedAreas.length < K.min.areas) {
  console.error('Parsed far fewer items than expected. The page layout may have changed; check scripts/airac-lib.mjs.');
  process.exit(2);
}

const points = readJSON('points.json'), navaids = readJSON('navaids.json'), traffic = readJSON('traffic.json');
const dp = diffPoints(points, parsedPts, K.addRoles), dn = diffNavaids(navaids, parsedNav);
print('Significant points', dp);
print('VOR/DME', dn);
const areasFile = path.join(dataDir, 'areas.json');
const storedAreas = fs.existsSync(areasFile) ? readJSON('areas.json').areas : [];
const da = diffAreas(storedAreas, parsedAreas);
print('Military areas (ENR 5.2)', da);

const referenced = new Set([...Object.values(traffic.gates).flatMap(g => g.pts), ...(traffic.mainAirports || []).flatMap(m => [...Object.values(m.arr), ...Object.values(m.dep)])]);
const blocked = dp.removed.filter(r => referenced.has(r.id));
if (blocked.length) console.log(`\n! Removed points still used by traffic.json: ${blocked.map(b => b.id).join(', ')}. Replace them there first.`);
const lostRole = dp.changed.filter(c => c.role && c.role[1] === null);
if (lostRole.length) console.log(`\n! No longer FRA relevant in the AIP: ${lostRole.map(c => c.id).join(', ')}. --write keeps their old role; drop them or reassign them in traffic.json by hand.`);

const closed = closedGateCheck(traffic, points, parsedPts);
for (const c of closed) {
  const odd = c.points.filter(p => p.status !== 'same');
  console.log(`\nClosed gate ${c.gate} (${c.label}, closed in traffic.json): ${c.points.length} points, ${odd.length ? `${odd.map(p => `${p.id} ${p.status}`).join(', ')}: check the closure still fits` : 'all in this edition with the same position and FRA role'}. The eAIP does not publish the closure.`);
}
const changes = [dp, dn, da].reduce((n, d) => n + d.changed.length + d.removed.length + d.added.length, 0);
const labels = Object.entries(amdt).filter(([k, v]) => v && meta0.airac[k] !== v).map(([k, v]) => ({ doc: k, data: meta0.airac[k], edition: v }));
for (const l of labels) console.log(`\n${l.doc}: the edition is at ${l.edition}; data/${code} says ${l.data}.${write ? '' : ' --write updates meta.json.'}`);
status({
  country: code, edition: ed.edition, published: true, dataEdition: meta0.airac.edition,
  changes, points: dp, navaids: dn, areas: da, amendments: labels, closedGates: closed,
  // data/<CODE> is behind this edition if it is on an earlier one, or anything in it differs
  behind: meta0.airac.edition < ed.edition || changes > 0 || labels.length > 0
});
if (write) {
  const byId = new Map(parsedPts.map(p => [p.id, p]));
  const keep = points
    .filter(p => byId.has(p.id) || referenced.has(p.id))
    .map(p => { const n = byId.get(p.id); return n ? { id: p.id, pos: n.pos, role: n.role || p.role } : p; });
  for (const a of dp.added) keep.push({ id: a.id, pos: a.pos, role: a.role });
  writeJSON('points.json', keep);
  const navById = new Map(parsedNav.map(n => [n.id, n]));
  writeJSON('navaids.json', navaids.map(n => { const p = navById.get(n.id); return p ? { ...n, pos: p.pos, freq: p.freq } : n; }));
  writeJSON('areas.json', {
    _note: 'Military areas from eAIP ENR 5.2, written by scripts/airac-update.mjs. Lateral limits and vertical limits as published (AIP notation). lateral: vertices without the closing one; circle: centre and radius. A limit of null means the AIP issues it by NOTAM. Where the AIP prints a limit as "L280", upperRead/lowerRead give the flight level it is read as, and note says so. "along border" segments follow data/<CODE>/borders.json, which is approximated.',
    _source: K.areasSource(ed.edition),
    areas: parsedAreas
  });
  const meta = readJSON('meta.json');
  K.updateMeta(meta, ed, amdt);
  writeJSON('meta.json', meta);
  console.log(`\nWrote data/${code}/points.json, navaids.json, areas.json and meta.json. Run \`npm test\` before committing.`);
} else if (changes) {
  console.log('\nRe-run with --write to apply.');
} else console.log(`\nNo changes to points, VOR/DMEs or military areas.${meta0.airac.edition !== ed.edition || labels.length ? ` --write would only update meta.json (${meta0.airac.edition !== ed.edition ? `edition ${meta0.airac.edition} to ${ed.edition}` : ''}${meta0.airac.edition !== ed.edition && labels.length ? ', ' : ''}${labels.length ? 'amendment labels' : ''}).` : ' Data is current for this edition.'}`);
