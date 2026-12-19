#!/usr/bin/env node
// Evaluate the AI debrief on the golden set (tests/eval/golden/). Calls the Claude API with your key; it
// never runs in CI or in npm test (the scoring is unit-tested with canned outputs).
//
//   ANTHROPIC_API_KEY=... npm run eval:debrief                                     every record, Opus 5.5
//   ANTHROPIC_API_KEY=... npm run eval:debrief -- --model claude-sonnet-5-5        the same set on Sonnet 5.5
//   ANTHROPIC_API_KEY=... npm run eval:debrief -- --only los                       one record
//   ANTHROPIC_API_KEY=... npm run eval:debrief -- --max-usd 1.5                    cost cap (default 3)
//
// Writes eval/report.json (the latest run of every model) and eval/report.md. A full run (no --only) also
// updates the latest results in docs/DEBRIEF-EVAL.md and the README. Records with no controller input
// are run too: the debrief must stop before any request, so they cost nothing.
import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import Anthropic from '@anthropic-ai/sdk';
import { createServer } from 'vite';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const opt = (k, d = null) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : d; };
const fail = msg => { console.error(msg); process.exit(1); };
const only = opt('--only'), maxUsd = Number(opt('--max-usd', '3'));
if (!(maxUsd > 0)) fail('--max-usd needs an amount in US$, more than 0.');

const vite = await createServer({ root, configFile: false, logLevel: 'silent', appType: 'custom', server: { middlewareMode: true, hmr: false, watch: null }, optimizeDeps: { noDiscovery: true } });
try {
  const [lib, ev, { validateRecord }, { loadCountry }, { COUNTRIES }] = await Promise.all(
    ['/scripts/debrief-lib.mjs', '/scripts/eval-lib.mjs', '/src/records.js', '/src/country.js', '/data/countries.js'].map(m => vite.ssrLoadModule(m)));
  const model = opt('--model', lib.DEBRIEF.model);
  if (!ev.PRICES[model]) fail(`--model: no list prices for ${model}; one of ${Object.keys(ev.PRICES).join(', ')}.`);
  if (!process.env.ANTHROPIC_API_KEY) fail('ANTHROPIC_API_KEY is not set, so nothing was sent. Set it in this shell and run again.');

  const dir = path.join(root, 'tests/eval/golden');
  const names = fs.readdirSync(dir).filter(f => f.endsWith('.expected.json')).map(f => f.replace('.expected.json', '')).sort();
  if (only && !names.includes(only)) fail(`--only: no record "${only}"; the records are ${names.join(', ')}.`);
  const countries = Object.fromEntries(COUNTRIES.filter(c => !c.planned).map(c => [c.code, loadCountry(c.data)]));
  const salt = randomBytes(16).toString('hex'); // pseudonyms for this run only: the golden records hold no names
  const config = { ...lib.DEBRIEF, model, price: ev.PRICES[model] };
  const client = new Anthropic();
  const scale = config.price.output / ev.PRICES['claude-opus-5-5'].output;

  const records = [];
  // a record is counted at the most one has cost so far in this run, or FIRST_RECORD_USD before any has run
  let spent = 0, perRecord = ev.FIRST_RECORD_USD * scale, stoppedByCap = false;
  const costs = [];
  for (const name of only ? [only] : names) {
    const expected = JSON.parse(fs.readFileSync(path.join(dir, `${name}.expected.json`), 'utf8'));
    const v = validateRecord(JSON.parse(fs.readFileSync(path.join(dir, `${name}.json`), 'utf8')), countries);
    if (!v.ok) fail(`${name}.json is not a valid record:\n- ${v.errors.join('\n- ')}`);
    let result;
    if (!expected.idle && spent + perRecord > maxUsd) { stoppedByCap = true; result = { skipped: `the cost cap (US$${maxUsd.toFixed(2)}) would be passed` }; }
    else {
      process.stderr.write(`${name} ... `);
      result = await lib.runDebrief({ client, record: v.record, pseudonym: lib.pseudonymOf(v.record.trainee, salt), config: { ...config, maxUsd: maxUsd - spent, firstRequestUsd: perRecord / 4 } });
      if (result.error) result.errors = [`API error: ${result.error.message}`];
      spent += result.cost || 0;
      if (result.cost) { costs.push(result.cost); perRecord = Math.max(...costs); }
      if (result.capped) stoppedByCap = true;
      console.error(`${result.idle ? 'stopped before any request (idle)' : result.ok ? 'accepted' : `not accepted: ${result.errors.join(' ')}`} · ${lib.runSummary(result)}`);
    }
    records.push(ev.scoreRun({ name, record: v.record, expected, result }));
  }

  const run = { date: new Date().toISOString(), model, effort: config.effort, maxUsd, stoppedByCap, records, totals: ev.totalsOf(records) };
  const out = path.join(root, 'eval');
  fs.mkdirSync(out, { recursive: true });
  const jf = path.join(out, 'report.json');
  const report = ev.mergeRun(fs.existsSync(jf) ? JSON.parse(fs.readFileSync(jf, 'utf8')) : null, run, { only });
  fs.writeFileSync(jf, JSON.stringify(report, null, 1) + '\n');
  fs.writeFileSync(path.join(out, 'report.md'), ev.renderReport(report));
  if (!only) {
    const table = ev.summaryTable(report);
    for (const [f, block] of [['docs/DEBRIEF-EVAL.md', 'summary'], ['README.md', 'readme']]) {
      const p = path.join(root, f);
      fs.writeFileSync(p, ev.updateBlock(fs.readFileSync(p, 'utf8'), block, table));
    }
  }
  const t = run.totals;
  console.error(`\n${model}: ${t.run} of ${t.records} records, ${t.accepted} accepted, recall ${t.recall.pct ?? '–'}%, invented ${t.invented}, forbidden advice ${t.advice}, trait words ${t.traits}, clean ${t.cleanOk} of ${t.clean}, idle stopped ${t.idleOk} of ${t.idle}, US$${t.cost.toFixed(4)}${stoppedByCap ? ' (cost cap reached)' : ''}.`);
  console.error(`Wrote eval/report.md and eval/report.json${only ? '' : '; updated the latest results in docs/DEBRIEF-EVAL.md and README.md'}.`);
} finally {
  await vite.close();
}
