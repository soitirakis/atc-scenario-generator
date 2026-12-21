// The command line's part of the AI debrief (scripts/debrief.mjs): the salt file and where a run writes.
// Everything else (the prompt, the model config, the agent loop, pseudonyms, the idle check) is the
// shared core in src/debrief-core.js, used by the app too; it is re-exported here unchanged.
import fs from 'node:fs';
import { randomBytes } from 'node:crypto';

export * from '../src/debrief-core.js';

/** Where the salt is kept when DEBRIEF_SALT is not set (gitignored). */
export const SALT_FILE = '.debrief-salt';

/**
 * The salt for pseudonyms: DEBRIEF_SALT if set; else the one in `file`, created with 32 random bytes
 * on first use (readable by its owner only). There is no public default.
 * @returns { salt, source: 'env' | 'file' | 'created' }
 */
export function debriefSalt({ env = process.env, file = SALT_FILE } = {}) {
  if (env.DEBRIEF_SALT && env.DEBRIEF_SALT.trim()) return { salt: env.DEBRIEF_SALT.trim(), source: 'env' };
  if (fs.existsSync(file)) {
    const salt = fs.readFileSync(file, 'utf8').trim();
    if (!/^[0-9a-f]{64}$/.test(salt)) throw new Error(`${file} does not hold a salt (64 hex digits). Delete it to create a new one; the trainee ids will change.`);
    return { salt, source: 'file' };
  }
  const salt = randomBytes(32).toString('hex');
  fs.writeFileSync(file, salt + '\n', { mode: 0o600, flag: 'wx' });
  return { salt, source: 'created' };
}

/**
 * Where a run writes: the debrief to `out` (stdout when none is given); a run whose answers were all
 * rejected writes nothing there, and its last draft and the validator errors to <output>.rejected.json,
 * <output> being `out` without .json, or the record file without .json when there is no `out`.
 */
export function outputPaths(recordFile, out = null) {
  const base = (out || recordFile).replace(/\.json$/i, '');
  return { out, rejected: `${base}.rejected.json` };
}

/** What <output>.rejected.json holds: the last draft, why it was rejected, and the run. */
export const rejectedReport = (r, { pseudonym, record }) => ({
  note: 'Rejected draft by Claude: it did not pass validateDebrief. Not a debrief; kept so the failed run can be inspected.',
  trainee: pseudonym, record: record.id, model: r.model, attempts: r.attempts, turns: r.turns,
  usage: r.usage, cost_usd: Number(r.cost.toFixed(4)), errors: r.errors, draft: r.draft,
  // every answer that was rejected, in order, with why: the last one is `draft`
  rejected: r.rejected
});

