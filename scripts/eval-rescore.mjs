#!/usr/bin/env node
// Score saved eval runs again with the current scorer (scripts/eval-lib.mjs), from the debriefs each report
// saved. Nothing is sent anywhere: no key is read and no request is made.
//
//   npm run eval:rescore                                          every eval/report-*.json
//   npm run eval:rescore -- eval/report-claude-opus-5-5-2026-12-20.json   one report
//
// The scores a run had go into its history first (the original ones are never lost), the .md is written
// again, and the comparison table in docs/DEBRIEF-EVAL.md and the README is rebuilt.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { createServer } from 'vite';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = path.join(root, 'eval');
const git = a => { try { return execFileSync('git', a, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { return null; } };
const head = git(['rev-parse', '--short', 'HEAD']);
const scorer = head && `${head}${git(['status', '--porcelain', '--', 'src', 'scripts', 'tests/eval']) ? '+changes' : ''}`;

const vite = await createServer({ root, configFile: false, logLevel: 'silent', appType: 'custom', server: { middlewareMode: true, hmr: false, watch: null }, optimizeDeps: { noDiscovery: true } });
try {
  const ev = await vite.ssrLoadModule('/scripts/eval-lib.mjs');
  const dir = path.join(root, 'tests/eval/golden');
  const golden = Object.fromEntries(fs.readdirSync(dir).filter(f => f.endsWith('.expected.json')).map(f => f.replace('.expected.json', ''))
    .map(n => [n, { record: JSON.parse(fs.readFileSync(path.join(dir, `${n}.json`), 'utf8')), expected: JSON.parse(fs.readFileSync(path.join(dir, `${n}.expected.json`), 'utf8')) }]));
  const args = process.argv.slice(2);
  const files = args.length ? args.map(f => path.resolve(f)) : fs.readdirSync(out).filter(f => /^report-.*\.json$/.test(f)).map(f => path.join(out, f));
  const scoredAt = new Date().toISOString();
  for (const f of files) {
    const run = JSON.parse(fs.readFileSync(f, 'utf8'));
    const next = ev.rescoreRun(run, golden, { scoredAt, scorer });
    fs.writeFileSync(f, JSON.stringify(next, null, 1) + '\n');
    fs.writeFileSync(f.replace(/\.json$/, '.md'), ev.renderReport(next));
    const k = (r, m) => (r.spread[m] ? r.spread[m].mean : '–');
    console.error(`${path.basename(f)}: invented ${k(run, 'invented')} → ${k(next, 'invented')}, forbidden advice ${k(run, 'advice')} → ${k(next, 'advice')}, clean ${k(run, 'cleanOk')} → ${k(next, 'cleanOk')}, "never assumed" but transferred ${k(next, 'control')}, uncited context ${k(next, 'context')} (means over ${run.repeat} run${run.repeat > 1 ? 's' : ''}).`);
  }
  const runs = fs.readdirSync(out).filter(f => /^report-.*\.json$/.test(f)).map(f => JSON.parse(fs.readFileSync(path.join(out, f), 'utf8')));
  const table = ev.summaryTable(runs);
  for (const [f, block] of [['docs/DEBRIEF-EVAL.md', 'summary'], ['README.md', 'readme']]) {
    const p = path.join(root, f);
    fs.writeFileSync(p, ev.updateBlock(fs.readFileSync(p, 'utf8'), block, table));
  }
  console.error('Rescored without any request; the scores before are in each report\'s history. Updated the comparison table in docs/DEBRIEF-EVAL.md and README.md.');
} finally {
  await vite.close();
}
