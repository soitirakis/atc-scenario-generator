#!/usr/bin/env node
// AI debrief (optional): a draft debrief of one session record, written by Claude for the instructor.
//
//   ANTHROPIC_API_KEY=... npm run debrief -- session.json            draft debrief JSON on stdout
//   npm run debrief -- session.json --dry-run                        what would be sent, no API call
//
// The key comes from ANTHROPIC_API_KEY only. It is never written anywhere, and nothing under src/
// talks to the API: the web app has no AI debrief. The model is pinned in DEBRIEF
// (scripts/debrief-lib.mjs). The trainee's pseudonym uses DEBRIEF_SALT, or a random salt kept in
// .debrief-salt (created on first run, gitignored). See README "AI debrief (optional)".
// Every run ends with one line on stderr: model, retry, tokens and the estimated cost.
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
  if (!dry && !process.env.ANTHROPIC_API_KEY) fail('ANTHROPIC_API_KEY is not set, so nothing was sent. Set it in this shell (export ANTHROPIC_API_KEY=...) and run again, or add --dry-run to see what would be sent.');

  let salt;
  try { salt = lib.debriefSalt({ file: path.join(root, lib.SALT_FILE) }); } catch (e) { fail(e.message); }
  if (salt.source === 'created') console.error(`Created ${lib.SALT_FILE} with a random salt for trainee ids. Keep it: the same trainee gets the same id only with the same salt.`);
  const record = v.record, pseudonym = lib.pseudonymOf(record.trainee, salt.salt), model = lib.DEBRIEF.model;

  if (dry) {
    const ctx = debriefContext(record, { pseudonym });
    console.log(JSON.stringify({ model, system: lib.SYSTEM, tools: DEBRIEF_TOOLS.map(t => t.name), first_message: ctx.overview, findings: JSON.parse(ctx.run('list_findings', {}).content) }, null, 2));
    console.error(`Dry run: nothing sent. Model ${model}. The trainee appears as ${pseudonym} (salt from ${salt.source === 'env' ? 'DEBRIEF_SALT' : lib.SALT_FILE}).`);
  } else {
    const r = await lib.runDebrief({ client: new Anthropic(), record, pseudonym, log: m => console.error(m) }); // the client reads ANTHROPIC_API_KEY
    const e = r.error;
    if (e) {
      r.errors = [e instanceof Anthropic.AuthenticationError ? 'The API key was not accepted (401). Check ANTHROPIC_API_KEY.'
        : e instanceof Anthropic.PermissionDeniedError ? `This key may not use ${model} (403).`
          : e instanceof Anthropic.RateLimitError ? 'Rate limited by the API (429). Try again in a minute.'
            : e instanceof Anthropic.APIError ? `API error ${e.status}: ${e.message}` : `The API request failed: ${e.message}`];
    }
    if (r.ok) console.log(JSON.stringify({ trainee: pseudonym, record: record.id, model, retry: r.attempts > 1, note: 'Draft by Claude for the instructor. Training aid, not an official assessment.', ...r.debrief }, null, 2));
    else console.error(`No debrief: ${r.errors.join(' ')}`);
    console.error(`Run: ${lib.runSummary(r)}.`);
    if (!r.ok) process.exit(2);
  }
} finally {
  await vite.close();
}
