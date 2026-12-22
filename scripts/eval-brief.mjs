#!/usr/bin/env node
// Evaluate the AI draft of the exercise brief's narrative on the golden set (tests/eval/brief-golden/).
// Calls the Claude API with your key; it never runs in CI or in npm test (the scoring is unit-tested with
// canned answers, tests/unit/eval-brief.test.js).
//
//   npm run eval:brief -- --golden                                                 write the golden set (no API)
//   ANTHROPIC_API_KEY=... npm run eval:brief                                       every scenario, Opus 5.5
//   ANTHROPIC_API_KEY=... npm run eval:brief -- --model claude-sonnet-5-5 --repeat 3
//   ANTHROPIC_API_KEY=... npm run eval:brief -- --only gen-bud-advanced --max-usd 1
//
// The golden set: the library scenarios (data/scenarios/) and BRIEF_GENERATED, as scenario files, each
// with <name>.expected.json (every inject and the peak must be mentioned), written once and then edited
// by hand (--force-expected rewrites them). A run writes eval/brief-report-<model>-<date>.json and .md
// (never overwriting one) and, after a full run, the comparison table in docs/DEBRIEF-EVAL.md.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import Anthropic from '@anthropic-ai/sdk';
import { createServer } from 'vite';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dir = path.join(root, 'tests/eval/brief-golden');
const args = process.argv.slice(2);
const opt = (k, d = null) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : d; };
const fail = msg => { console.error(msg); process.exit(1); };
const write = (f, v) => fs.writeFileSync(f, JSON.stringify(v, null, 1) + '\n');
const git = a => { try { return execFileSync('git', a, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { return null; } };

const vite = await createServer({ root, configFile: false, logLevel: 'silent', appType: 'custom', server: { middlewareMode: true, hmr: false, watch: null }, optimizeDeps: { noDiscovery: true } });
try {
  const [core, { runBriefDraft }, bl, ev, { exerciseBrief }, sc, { loadCountry }, { default: RO }] = await Promise.all(
    ['/src/debrief-core.js', '/src/brief-core.js', '/scripts/eval-brief-lib.mjs', '/scripts/eval-lib.mjs', '/src/exercise.js', '/src/scenario.js', '/src/country.js', '/data/RO/index.js'].map(m => vite.ssrLoadModule(m)));
  const C = loadCountry(RO), countries = { RO: C };

  if (args.includes('--golden')) {
    fs.mkdirSync(dir, { recursive: true });
    const lib = path.join(root, 'data/scenarios');
    const sources = [
      ...fs.readdirSync(lib).filter(f => f.endsWith('.json')).sort().map(f => ({ name: f.replace('.json', ''), kind: 'library', note: `The library scenario data/scenarios/${f}.`, scn: sc.validateScenarioFile(JSON.parse(fs.readFileSync(path.join(lib, f), 'utf8')), countries).scenario })),
      ...bl.BRIEF_GENERATED.map(g => ({ name: g.name, kind: 'generated', note: `${g.note} ${g.sector} seed ${g.seed}, ${g.difficulty}, ${g.duration} min.`, scn: sc.buildLocalScenario(C, { sector: g.sector, difficulty: g.difficulty, duration: g.duration, seed: g.seed, objective: 'Sector routine, requests and conflicts in a busy sector.' }) }))
    ];
    for (const s of sources) {
      const file = sc.exportScenario(s.scn, 'RO'), r = exerciseBrief(file, countries);
      if (!r.ok) fail(`${s.name}: ${r.errors.join(' ')}`);
      write(path.join(dir, `${s.name}.json`), file);
      const ef = path.join(dir, `${s.name}.expected.json`);
      if (!fs.existsSync(ef) || args.includes('--force-expected')) write(ef, bl.expectedFromBrief(r.brief, { kind: s.kind, note: s.note }));
      console.log(`${s.name}: ${r.brief.injects.length} injects, ${r.brief.conflicts.stca.length} conflicts, peak ${r.brief.peak.count} at minute ${r.brief.peak.min}`);
    }
    process.exit(0);
  }

  const only = opt('--only'), maxUsd = Number(opt('--max-usd', '3')), repeat = Number(opt('--repeat', '1')), model = opt('--model', core.DEBRIEF.model);
  if (!(maxUsd > 0)) fail('--max-usd needs an amount in US$, more than 0.');
  if (!(Number.isInteger(repeat) && repeat >= 1 && repeat <= 10)) fail('--repeat needs a whole number of runs, 1 to 10.');
  if (!ev.PRICES[model]) fail(`--model: no list prices for ${model}; one of ${Object.keys(ev.PRICES).join(', ')}.`);
  if (!process.env.ANTHROPIC_API_KEY) fail('ANTHROPIC_API_KEY is not set, so nothing was sent. Set it in this shell and run again.');
  const names = fs.readdirSync(dir).filter(f => f.endsWith('.expected.json')).map(f => f.replace('.expected.json', '')).sort();
  if (only && !names.includes(only)) fail(`--only: no scenario "${only}"; they are ${names.join(', ')}.`);
  const head = git(['rev-parse', '--short', 'HEAD']), code = head && `${head}${git(['status', '--porcelain', '--', 'src', 'scripts', 'tests/eval']) ? '+changes' : ''}`;
  const config = { ...core.DEBRIEF, model, price: ev.PRICES[model] }, client = new Anthropic();

  const reps = [];
  let spent = 0, perRun = ev.FIRST_RECORD_USD * config.price.output / ev.PRICES['claude-opus-5-5'].output, stoppedByCap = false;
  for (let i = 1; i <= repeat; i++) {
    const records = [];
    for (const name of only ? [only] : names) {
      const expected = JSON.parse(fs.readFileSync(path.join(dir, `${name}.expected.json`), 'utf8'));
      const r = exerciseBrief(JSON.parse(fs.readFileSync(path.join(dir, `${name}.json`), 'utf8')), countries);
      if (!r.ok) fail(`${name}.json: ${r.errors.join(' ')}`);
      let result;
      if (spent + perRun > maxUsd) { stoppedByCap = true; result = { skipped: `the cost cap (US$${maxUsd.toFixed(2)}) would be passed` }; }
      else {
        process.stderr.write(`${repeat > 1 ? `run ${i}, ` : ''}${name} ... `);
        result = await runBriefDraft({ client, brief: r.brief, config: { ...config, maxUsd: maxUsd - spent, firstRequestUsd: perRun / 4 } });
        if (result.error) result.errors = [`API error: ${result.error.message}`];
        spent += result.cost || 0;
        if (result.cost) perRun = Math.max(perRun, result.cost);
        if (result.capped) stoppedByCap = true;
        console.error(`${result.ok ? 'accepted' : `not accepted: ${result.errors.join(' ')}`} · ${core.runSummary(result)}`);
      }
      records.push(bl.scoreBriefRun({ name, brief: r.brief, expected, result }));
    }
    reps.push({ records, totals: bl.briefTotals(records) });
  }

  const run = bl.buildBriefRun({ date: new Date().toISOString(), model, effort: config.effort, maxUsd, code, only, stoppedByCap, reps });
  const out = path.join(root, 'eval');
  fs.mkdirSync(out, { recursive: true });
  const name = ev.reportName(run, n => fs.existsSync(path.join(out, `${n}.json`)), 'brief-report');
  write(path.join(out, `${name}.json`), run);
  fs.writeFileSync(path.join(out, `${name}.md`), bl.renderBriefReport(run));
  if (!only) {
    const runs = fs.readdirSync(out).filter(f => /^brief-report-.*\.json$/.test(f)).map(f => JSON.parse(fs.readFileSync(path.join(out, f), 'utf8')));
    const p = path.join(root, 'docs/DEBRIEF-EVAL.md');
    fs.writeFileSync(p, ev.updateBlock(fs.readFileSync(p, 'utf8'), 'brief', bl.briefSummaryTable(runs)));
  }
  const t = reps[0].totals, s = run.spread, m = k => (s[k] ? (repeat > 1 ? `${s[k].mean} (${s[k].min}–${s[k].max})` : s[k].mean) : '–');
  console.error(`\n${model}${repeat > 1 ? `, ${repeat} runs (mean, range)` : ''}: ${t.run} of ${t.records} scenarios, ${m('accepted')} accepted, recall ${m('recall')}%, invented ${m('invented')}, "altitude" ${m('wording')}, US$${spent.toFixed(4)} in all${stoppedByCap ? ' (cost cap reached)' : ''}.`);
  console.error(`Wrote eval/${name}.md and eval/${name}.json${only ? '' : '; updated the comparison table in docs/DEBRIEF-EVAL.md'}.`);
} finally {
  await vite.close();
}
