// AI debrief agent (scripts/debrief.mjs): Claude reads a session record through the tools in
// src/debrief-tools.js and answers in the JSON of src/debrief-schema.js, which validateDebrief checks
// before anything is printed; a rejected answer gets one retry with the reasons, and one rejected only
// for length up to two attempts that only ask to shorten (DEBRIEF). The client is passed
// in, so the unit tests run this with a mock and no network.
import fs from 'node:fs';
import { createHash, randomBytes } from 'node:crypto';
import { DEBRIEF_TOOLS, debriefContext } from '../src/debrief-tools.js';
import { byTrainee } from '../src/records.js';
import { DEBRIEF_SCHEMA, DEBRIEF_LIMITS, validateDebrief, parseDebrief, isLengthError, OBSERVED_COMPETENCIES } from '../src/debrief-schema.js';

/**
 * model: pinned; every run uses it and records it in the output. No fallback model: a refusal stops.
 * price: US$ per million tokens for that model (Anthropic API list prices): input, cache write
 * (5 min), cache read, output. turns: requests in a run (tool rounds and answers together), at most.
 * retries: answers rejected by validateDebrief for anything but length before it gives up. shortens:
 * more attempts for answers rejected only for length (a text, the summary or a list too long), which
 * only ask to shorten. A config may also set maxUsd (the evaluation's cost cap): the run stops before a
 * request that could take it past that, counting the next request at 1.5 times the last one, and the
 * first at firstRequestUsd.
 */
export const DEBRIEF = {
  model: 'claude-opus-5-5',
  effort: 'medium',
  maxTokens: 16000,
  price: { input: 4, cacheWrite: 5, cacheRead: 0.2, output: 20 },
  turns: 12,
  retries: 1,
  shortens: 2
};

export const SYSTEM = `You draft a debrief of one simulated en-route ATC training session for the instructor, who reviews and edits it before using it. It is a drafting aid, not an assessment.

The first message is an overview of the session. Use the tools to read the findings and the record behind them before you write. The findings are the only judgements: explain them, link them to the events and clearances that led to them, and say what the trainee could do differently. Never add a finding of your own and never give a score, a rating, a grade or a percentage.

Use only numbers that appear in what you read: times, measured values, limits, levels and counts. A count written as "2 of 3" or "2/3" must be one in the overview (requests answered, injects fired, objectives met, findings of a type out of all findings).

Observations describe what happened: times, clearances, levels, distances. Never characterise the trainee ("loses the picture", "struggled", "careless", "excellent"): judgements are for the instructor. The objective in the overview is what the instructor set out to train, not something that happened.

Write at most ${DEBRIEF_LIMITS.observations} observations, ordered by safety impact: losses of separation first, then STCA alerts, then the rest. If the findings are of more kinds than the observations can hold, end the summary by naming each finding left out, with its id and in a few words ("Not covered below: F10, THY2536's level request not answered within 60 s."), so that every finding appears somewhere. Every observation cites at least one finding id (F...) plus any timeline event (E), clearance (C), inject (I) or STCA alert (S) ids it rests on; every id written in its text must be in its evidence, so do not mention a finding in passing without citing it, and names the competency of one of the findings it cites. Group findings in one observation only when they are of the same kind (the same finding type and, for inject findings, the same kind of inject) or concern the same aircraft as one chain of events, such as the STCA alert and the loss of separation of one pair. Never present findings of different kinds as if they were one: a level bust is not a request. Advise a clearance only for an aircraft under the trainee's control at that time: get_aircraft gives its control state. Traffic in the sector when the session started was assumed then: that is not a trainee action, and the aircraft was the trainee's. Say an aircraft was never assumed only when its control state is "never assumed"; when the state is inferred or unknown, do not say it was never assumed. For an aircraft the trainee never assumed, the advice is to assume it first; never advise acting on an aircraft "assumed or not". An inject on an aircraft the trainee had already transferred (list_findings and get_grading give after_transfer) was not the trainee's to act on: say that it came after the transfer, and give no advice to act on it or on transferred traffic. Strengths cite the events, clearances or injects that went well, never a finding. next_focus names one to three competencies to work on next, from: ${OBSERVED_COMPETENCIES.join(', ')}. If the session has no findings, say so and keep the observations empty. A record saved by an older version of the simulator may have been graded by older rules: the overview's grading lists the results judged again with the current rules (the findings already use them) and the ones that could not be checked (older_engine). When a finding rests on a result from an older engine, say so in its observation; never present a stored result that was judged again as the current one.

Lengths, in characters including spaces; an answer over any of them is rejected:
- summary: at most ${DEBRIEF_LIMITS.summaryChars} characters (a few sentences);
- each observation text: at most ${DEBRIEF_LIMITS.textChars} characters;
- each strength text: at most ${DEBRIEF_LIMITS.textChars} characters;
- each next_focus text: at most ${DEBRIEF_LIMITS.textChars} characters;
- at most ${DEBRIEF_LIMITS.observations} observations, and at most ${DEBRIEF_LIMITS.items} strengths and ${DEBRIEF_LIMITS.items} focus items.

The overview gives the trainee as a pseudonymous id. Write "the trainee" in every text: never the id, and never a name. Write in plain, operational English for an ATC instructor. Answer with the JSON object only.`;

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

/** The trainee's pseudonymous id: a salted hash of the name as progress.js groups it (case and spacing ignored). */
export function pseudonymOf(trainee, salt) {
  if (!salt) throw new Error('pseudonymOf needs a salt (debriefSalt).');
  const key = String(trainee || '').trim().replace(/\s+/g, ' ').toLowerCase();
  return key ? `T-${createHash('sha256').update(`${salt}\n${key}`).digest('hex').slice(0, 8)}` : 'T-unnamed';
}

/**
 * Why a record is not worth a debrief, or null: a session with no controller input (no clearance,
 * assume, transfer or reply in the record; the system entries for traffic assumed at the start are not input) has nothing for the model to explain beyond the findings,
 * which the app already lists (busy.json: 0 commands, 17 findings). Checked before any API call.
 */
export function idleReason(record) {
  if (record.clearances.some(byTrainee)) return null;
  return 'No controller input in this session: the record has no clearances, assumes, transfers or replies, so there is nothing to debrief beyond the findings the app already lists. Nothing was sent.';
}

/**
 * The instructor's lines about grading (gradingNote, src/regrade.js): one per result judged again with
 * the current rules, and one per result kept from the older engine that saved the record. None for a
 * record graded by the current one.
 */
export function gradingLines(g) {
  const out = [];
  if (g.regraded.length) out.push(`Saved as version ${g.record_version}: re-graded with the current rules, and the debrief uses these results:`, ...g.regraded.map(t => `  ${t}`));
  if (g.older_engine.length) out.push(`Graded by an older engine (record version ${g.record_version}) and not checkable from the record; the debrief says so where a finding rests on one:`, ...g.older_engine.map(t => `  ${t}`));
  return out;
}

/** US$ for a usage total, at DEBRIEF.price. */
export const costOf = (u, price = DEBRIEF.price) => (u.input * price.input + u.cacheWrite * price.cacheWrite + u.cacheRead * price.cacheRead + u.output * price.output) / 1e6;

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

/** The line printed at the end of every run, whatever the outcome. */
export function runSummary(r) {
  const served = r.served.filter(m => m !== r.model);
  return [
    `model ${r.model}${served.length ? ` (responses from ${[...new Set(served)].join(', ')})` : ''}`,
    `${r.turns} request${r.turns === 1 ? '' : 's'}`,
    `${r.attempts > 1 ? `retry: yes (${r.attempts} answers${r.shortens ? `, ${r.shortens} only to shorten` : ''})` : 'retry: no'}`,
    `input ${r.usage.input + r.usage.cacheWrite + r.usage.cacheRead} tokens (${r.usage.cacheRead} cache read, ${r.usage.cacheWrite} cache write), output ${r.usage.output} tokens`,
    `estimated cost US$${r.cost.toFixed(4)} at ${r.model} list prices`
  ].join(' · ');
}

/**
 * Run the debrief agent on one record.
 * @param o { client (an Anthropic client, or a mock with messages.create), record, pseudonym, config, log }
 * @returns { ok, debrief | errors, error (the API error, if one stopped it), model, served (model id of
 *   each response), attempts, turns, usage: { input, cacheWrite, cacheRead, output }, cost }
 */
export async function runDebrief({ client, record, pseudonym, config = DEBRIEF, log = () => {} }) {
  const idle = idleReason(record);
  if (idle) return { ok: false, idle: true, errors: [idle], model: config.model, served: [], attempts: 0, turns: 0, retries: 0, shortens: 0, rejected: [], usage: { input: 0, cacheWrite: 0, cacheRead: 0, output: 0 }, cost: 0 };
  const ctx = debriefContext(record, { pseudonym });
  const messages = [{ role: 'user', content: `Session overview (JSON):\n${JSON.stringify(ctx.overview, null, 1)}\n\nDraft the debrief.` }];
  const usage = { input: 0, cacheWrite: 0, cacheRead: 0, output: 0 }, served = [];
  let attempts = 0, turns = 0, retries = 0, shortens = 0;
  const rejected = []; // every rejected answer with its errors, for <output>.rejected.json
  const done = r => ({ ...r, model: config.model, served, attempts, turns, retries, shortens, rejected, usage, cost: costOf(usage, config.price) });

  let lastCost = 0;
  while (turns < config.turns) {
    if (config.maxUsd !== undefined) {
      const next = turns ? lastCost * 1.5 : config.firstRequestUsd || 0;
      if (costOf(usage, config.price) + next > config.maxUsd) return done({ ok: false, capped: true, errors: [`Stopped before request ${turns + 1}: it could take the run past the US$${config.maxUsd.toFixed(2)} cost cap.`] });
    }
    turns++;
    let res;
    try {
      res = await client.messages.create({
        model: config.model, max_tokens: config.maxTokens, system: SYSTEM, tools: DEBRIEF_TOOLS, messages: [...messages],
        cache_control: { type: 'ephemeral' },
        output_config: { effort: config.effort, format: { type: 'json_schema', schema: DEBRIEF_SCHEMA } }
      });
    } catch (error) {
      return done({ ok: false, error, errors: [`The API request failed: ${error.message}`] });
    }
    served.push(res.model || config.model);
    const u = res.usage || {};
    usage.input += u.input_tokens || 0; usage.cacheWrite += u.cache_creation_input_tokens || 0;
    usage.cacheRead += u.cache_read_input_tokens || 0; usage.output += u.output_tokens || 0;
    lastCost = costOf({ input: u.input_tokens || 0, cacheWrite: u.cache_creation_input_tokens || 0, cacheRead: u.cache_read_input_tokens || 0, output: u.output_tokens || 0 }, config.price);

    if (res.stop_reason === 'refusal') {
      const why = res.stop_details && res.stop_details.category ? ` (category: ${res.stop_details.category})` : '';
      return done({ ok: false, errors: [`Claude (${config.model}) declined to write this debrief${why}. No debrief was written, and no other model was tried.`] });
    }
    if (res.stop_reason === 'max_tokens') return done({ ok: false, errors: ['The answer was cut off at the token limit.'] });
    messages.push({ role: 'assistant', content: res.content });

    const calls = res.content.filter(b => b.type === 'tool_use');
    if (calls.length) {
      messages.push({ role: 'user', content: calls.map(c => { const r = ctx.run(c.name, c.input); log(`tool ${c.name} ${JSON.stringify(c.input)}`); return { type: 'tool_result', tool_use_id: c.id, content: r.content, ...(r.ok ? {} : { is_error: true }) }; }) });
      continue;
    }

    attempts++;
    const text = res.content.filter(b => b.type === 'text').map(b => b.text).join('');
    const p = parseDebrief(text), v = p.ok ? validateDebrief(p.value, ctx) : p;
    if (v.ok) return done({ ok: true, debrief: p.value });
    log(`answer ${attempts} rejected: ${v.errors.join(' | ')}`);
    rejected.push({ answer: attempts, errors: v.errors, draft: p.ok ? p.value : text });
    // rejected only for length: an attempt that asks to shorten, up to config.shortens; anything else
    // (evidence, numbers, names, scores, shape) has config.retries; the last draft goes to <output>.rejected.json
    const lengthOnly = v.errors.every(isLengthError);
    if (lengthOnly && shortens < config.shortens) {
      shortens++;
      messages.push({ role: 'user', content: `Your debrief is accepted apart from its length. Shorten only these, and keep everything else as it is (the ids, the evidence, the numbers, the order):\n- ${v.errors.join('\n- ')}\nAnswer with the whole JSON object again.` });
    } else if (retries < config.retries) {
      retries++;
      messages.push({ role: 'user', content: `Your debrief was rejected:\n- ${v.errors.join('\n- ')}\nCorrect these and answer with the whole JSON object again.` });
    } else return done({ ok: false, errors: v.errors, draft: p.ok ? p.value : text });
  }
  return done({ ok: false, errors: [`No answer after ${config.turns} rounds of tool calls.`] });
}
