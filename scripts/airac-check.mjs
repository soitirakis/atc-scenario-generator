#!/usr/bin/env node
// Weekly AIRAC check (.github/workflows/airac-check.yml): runs the AIRAC report, without --write, for
// the edition in force by the AIRAC calendar and for the next one, and says which issues to open:
// data/RO behind the edition in force, a new edition published, a closed gate whose points changed,
// or a report that failed. With --open-issues it opens them with the gh CLI, skipping any already open
// (same title); a published edition is also skipped when an open pull request names it.
//
//   node scripts/airac-check.mjs                    # print what it would open
//   node scripts/airac-check.mjs --open-issues      # open them (needs GH_TOKEN, as in the workflow)
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { airacDates, airacIssues } from './airac-lib.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2), arg = n => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : null; };
const today = arg('--date') || new Date().toISOString().slice(0, 10);
const [current, next] = airacDates(new Date(today));

function report(edition) {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'airac-')), 'status.json');
  const r = spawnSync(process.execPath, [path.join(root, 'scripts/airac-update.mjs'), '--edition', edition, '--status-file', file, '--date', today], { cwd: root, encoding: 'utf8' });
  const output = `${r.stdout || ''}${r.stderr || ''}`.split('\n').filter(l => !/^Warning: TT:/.test(l)).join('\n');
  console.log(`--- report for edition ${edition} (exit ${r.status})\n${output.trim()}\n`);
  return { edition, code: r.status, status: fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null, output };
}

const issues = airacIssues({ current: report(current), next: report(next) });
if (!issues.length) console.log(`No issue to open: data/RO matches edition ${current}, and edition ${next} is not published or brings nothing new.`);
const gh = a => execFileSync('gh', a, { cwd: root, encoding: 'utf8' });
for (const i of issues) {
  if (!args.includes('--open-issues')) { console.log(`Would open: ${i.title}\n${i.body}\n`); continue; }
  const open = JSON.parse(gh(['issue', 'list', '--state', 'open', '--limit', '200', '--json', 'title'])).map(x => x.title);
  const edition = (i.title.match(/\d{4}-\d{2}-\d{2}/) || [''])[0];
  const prs = JSON.parse(gh(['pr', 'list', '--state', 'open', '--limit', '200', '--json', 'title'])).map(x => x.title);
  if (open.includes(i.title)) { console.log(`Already open: ${i.title}`); continue; }
  // a pull request that prepares a published edition covers it; data behind the edition in force is always raised
  if (/ is published$/.test(i.title) && prs.some(t => t.includes(edition))) { console.log(`An open pull request covers ${edition}: ${i.title} not opened.`); continue; }
  console.log(gh(['issue', 'create', '--title', i.title, '--body', `${i.body}\n\n_Opened by the weekly AIRAC check (.github/workflows/airac-check.yml)._`]).trim());
}
