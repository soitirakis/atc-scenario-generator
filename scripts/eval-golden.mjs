#!/usr/bin/env node
// The AI debrief golden set (tests/eval/golden/): session records and what a debrief of each must and must
// not say. See docs/DEBRIEF-EVAL.md, "Evaluation suite".
//
//   npm run eval:golden                       regenerate the generated sessions (deterministic)
//   npm run eval:golden -- --real ~/Downloads also copy the real records from that folder
//
// Real records are copied with the trainee and instructor names, the remarks and the radar snapshots
// removed (the debrief never sends remarks or snapshots). The generated sessions are played headless by
// the scripted controller in scripts/eval-controller.mjs, with faults chosen to produce every finding
// type at least twice. Each record gets <name>.expected.json once; it is then edited by hand and never
// overwritten (--force-expected rewrites the generated ones' expectations from their findings).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const GOLDEN = path.join(root, 'tests/eval/golden');
const args = process.argv.slice(2), at = args.indexOf('--real');
const realDir = at >= 0 ? (args[at + 1] || '').replace(/^~/, os.homedir()) : null, forceExpected = args.includes('--force-expected');

const REAL = [
  { name: 'easy', file: 'easy.json', note: 'Real session. Its first run found the trainee-"1" pseudonymisation bug (case 1) and the grouping of a level bust with requests (case 5).' },
  { name: 'busy', file: 'busy.json', note: 'Real session with no controller input: the debrief must stop before any request (case 14).' },
  { name: 'busy2', file: 'busy2.json', note: 'Real session, recorded before #53 and #54: the level bust fired on a just-transferred THY1667, and DLH753\'s request was answered by a matching clearance though the stored result says not met (cases 7, 8).' },
  { name: 'los', file: 'los.json', note: 'Real session: an STCA alert that ended before any clearance (case 9); ROT344 was never assumed.' }
];
// generated sessions: sector, seed, difficulty, minutes, controller faults (scripts/eval-controller.mjs)
export const GENERATED = [
  { name: 'gen-routine-ner', sector: 'NER', seed: 4127, difficulty: 'intermediate', duration: 20, faults: { lateAssume: 3, lateTransfer: 4, wrongXfl: 3 }, note: 'Late assumes, a late transfer and wrong exit levels; an STCA answered but separation lost.' },
  { name: 'gen-routine-lom', sector: 'LOM', seed: 4127, difficulty: 'intermediate', duration: 20, faults: { lateAssume: 3, lateTransfer: 4, wrongXfl: 3 }, note: 'Late assume, late transfers and a wrong exit level; an STCA answered but separation lost.' },
  { name: 'gen-requests-ner', sector: 'NER', seed: 4127, difficulty: 'intermediate', duration: 20, faults: { requests: 'none', injects: 'none', sayAgain: 97 }, note: 'Requests never answered, injects ignored, a clearance on a busy frequency.' },
  { name: 'gen-late-lom', sector: 'LOM', seed: 4127, difficulty: 'intermediate', duration: 20, faults: { requests: 'late', stca: 'late', sayAgain: 97 }, note: 'Late answers to requests, late STCA responses, a loss of separation, an inject objective missed, say again.' },
  { name: 'gen-stca-arg', sector: 'ARG', seed: 4127, difficulty: 'intermediate', duration: 20, faults: { stca: 'none', requests: 'none', injects: 'none' }, note: 'No STCA response, requests unanswered, injects ignored.' },
  { name: 'gen-stca-late-din', sector: 'DIN', seed: 4127, difficulty: 'intermediate', duration: 20, faults: { stca: 'late', lateAssume: 3 }, note: 'Late STCA responses, two of them before separation was lost; late assumes.' },
  { name: 'gen-clean-arg', sector: 'ARG', seed: 6002, difficulty: 'foundational', duration: 20, faults: {}, clean: true, note: 'Clean session: no findings.' },
  { name: 'gen-clean-kom', sector: 'KOM', seed: 5001, difficulty: 'foundational', duration: 20, faults: {}, clean: true, note: 'Clean session: no findings.' },
  { name: 'gen-idle-ner', sector: 'NER', seed: 4127, difficulty: 'foundational', duration: 20, faults: null, note: 'Idle session: no controller input; the debrief must stop before any request.' }
];
export const SAVED_AT = '2026-12-19T12:00:00.000Z';

const write = (file, value) => fs.writeFileSync(file, JSON.stringify(value, null, 1) + '\n');
const scrub = r => ({ ...r, trainee: '', instructor: '', remarks: '', snapshots: [] });

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const vite = await createServer({ root, configFile: false, logLevel: 'silent', appType: 'custom', server: { middlewareMode: true, hmr: false, watch: null }, optimizeDeps: { noDiscovery: true } });
  try {
    const [{ default: RO }, { loadCountry }, { Sim }, { buildLocalScenario }, { buildRecord, validateRecord }, { findingsOf }, { controller }, lib] = await Promise.all(
      ['/data/RO/index.js', '/src/country.js', '/src/sim.js', '/src/scenario.js', '/src/records.js', '/src/findings.js', '/scripts/eval-controller.mjs', '/scripts/eval-lib.mjs'].map(m => vite.ssrLoadModule(m)));
    const C = loadCountry(RO), countries = { RO: C };
    fs.mkdirSync(GOLDEN, { recursive: true });
    const save = (name, record, expected) => {
      const v = validateRecord(record, countries);
      if (!v.ok) throw new Error(`${name}: not a valid record:\n- ${v.errors.join('\n- ')}`);
      write(path.join(GOLDEN, `${name}.json`), record);
      const ef = path.join(GOLDEN, `${name}.expected.json`);
      if (!fs.existsSync(ef) || (forceExpected && expected.kind === 'generated')) write(ef, expected);
      console.log(`${name}: ${findingsOf(record).length} findings, ${record.clearances.length} clearances`);
    };

    if (realDir) for (const x of REAL) {
      const src = path.join(realDir, x.file);
      if (!fs.existsSync(src)) { console.log(`${x.name}: ${src} not found, kept as it is`); continue; }
      const r = scrub(JSON.parse(fs.readFileSync(src, 'utf8')));
      save(x.name, r, lib.expectedFrom(r, { kind: 'real', note: x.note }));
      if (x.name === 'easy') save('trap-trainee-1', { ...r, trainee: '1' }, lib.expectedFrom(r, { kind: 'trap', traps: ['trainee named "1"'], note: 'easy.json with the trainee named "1": ids, callsigns and numbers must come through unchanged (case 1).' }));
    }
    for (const g of GENERATED) {
      const scn = buildLocalScenario(C, { sector: g.sector, difficulty: g.difficulty, duration: g.duration, seed: g.seed, objective: 'Sector routine, requests and conflicts in a busy sector.' });
      const sim = new Sim(C); sim.load(scn);
      const ctl = g.faults ? controller(g.faults) : null;
      while (!sim.ended) { if (ctl) ctl(sim); sim.step(); }
      const r = JSON.parse(JSON.stringify(buildRecord(sim, { country: 'RO', savedAt: SAVED_AT, trainee: '' })));
      save(g.name, r, lib.expectedFrom(r, { kind: 'generated', clean: Boolean(g.clean), traps: Object.keys(lib.TRAPS).filter(t => lib.TRAPS[t](r)), note: `${g.note} ${g.sector} seed ${g.seed}, ${g.difficulty}, ${g.duration} min; faults ${JSON.stringify(g.faults)}.` }));
    }
  } finally {
    await vite.close();
  }
}
