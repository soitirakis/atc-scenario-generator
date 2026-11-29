#!/usr/bin/env node
// AI debrief (optional): a draft debrief of one session record, written by Claude for the instructor.
//
//   ANTHROPIC_API_KEY=... npm run debrief -- session.json            draft debrief JSON on stdout
//   npm run debrief -- session.json --dry-run                        what would be sent, no API call
//
// The key comes from ANTHROPIC_API_KEY only. It is never written anywhere, and nothing under src/
// talks to the API: the web app has no AI debrief. See README "AI debrief (optional)" for what is
// sent and what is not. The answer is checked by validateDebrief (src/debrief-schema.js) first.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Anthropic from '@anthropic-ai/sdk';
import { createServer } from 'vite';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2), dry = args.includes('--dry-run'), file = args.find(a => !a.startsWith('--'));
const fail = (msg, code = 1) => { console.error(msg); process.exit(code); };
if (!file) fail('Usage: npm run debrief -- <session-record.json> [--dry-run]');

// the app's modules import JSON data, which plain Node does not load: Vite loads them, as in the tests
const vite = await createServer({ root, configFile: false, logLevel: 'silent', appType: 'custom', server: { middlewareMode: true, hmr: false, watch: null }, optimizeDeps: { noDiscovery: true } });
try {
  const [{ validateRecord }, { loadCountry }, { COUNTRIES }, lib, { debriefContext, DEBRIEF_TOOLS }] = await Promise.all(
    ['/src/records.js', '/src/country.js', '/data/countries.js', '/scripts/debrief-lib.mjs', '/src/debrief-tools.js'].map(m => vite.ssrLoadModule(m)));

  let j;
  try { j = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { fail(`${file}: not a JSON file (${e.message}).`); }
  const countries = Object.fromEntries(COUNTRIES.filter(c => !c.planned).map(c => [c.code, loadCountry(c.data)]));
  const v = validateRecord(j, countries);
  if (!v.ok) fail(`${file} is not a valid session record:\n- ${v.errors.join('\n- ')}`);
  const record = v.record, pseudonym = lib.pseudonymOf(record.trainee, process.env.DEBRIEF_SALT || undefined);

  if (dry) {
    const ctx = debriefContext(record, { pseudonym });
    console.log(JSON.stringify({ model: lib.MODEL, system: lib.SYSTEM, tools: DEBRIEF_TOOLS.map(t => t.name), first_message: ctx.overview, findings: JSON.parse(ctx.run('list_findings', {}).content) }, null, 2));
    console.error(`Dry run: nothing sent. The trainee appears as ${pseudonym}.`);
  } else {
    if (!process.env.ANTHROPIC_API_KEY) fail('ANTHROPIC_API_KEY is not set, so nothing was sent. Set it in this shell (export ANTHROPIC_API_KEY=...) and run again, or add --dry-run to see what would be sent.');
    const client = new Anthropic(); // reads ANTHROPIC_API_KEY
    let r;
    try {
      r = await lib.runDebrief({ client, record, pseudonym, log: m => console.error(m) });
    } catch (e) {
      if (e instanceof Anthropic.AuthenticationError) fail('The API key was not accepted (401). Check ANTHROPIC_API_KEY.');
      if (e instanceof Anthropic.RateLimitError) fail('Rate limited by the API (429). Try again in a minute.');
      if (e instanceof Anthropic.APIError) fail(`API error ${e.status}: ${e.message}`);
      throw e;
    }
    const cost = `${r.turns} request${r.turns > 1 ? 's' : ''}, ${r.usage.input + r.usage.cacheWrite + r.usage.cacheRead} input and ${r.usage.output} output tokens, about US$${r.cost.toFixed(3)}`;
    if (!r.ok) fail(`No debrief: ${r.errors.join(' ')}\n(${cost})`, 2);
    console.log(JSON.stringify({ trainee: pseudonym, record: record.id, note: 'Draft by Claude for the instructor. Training aid, not an official assessment.', ...r.debrief }, null, 2));
    console.error(`Draft debrief: ${cost}.`);
  }
} finally {
  await vite.close();
}
