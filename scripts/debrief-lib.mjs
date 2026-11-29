// AI debrief agent (scripts/debrief.mjs): Claude reads a session record through the tools in
// src/debrief-tools.js and answers in the JSON of src/debrief-schema.js, which validateDebrief checks
// before anything is printed; a rejected answer gets one retry with the reasons. The client is passed
// in, so the unit tests run this with a mock and no network.
import { createHash } from 'node:crypto';
import { DEBRIEF_TOOLS, debriefContext } from '../src/debrief-tools.js';
import { DEBRIEF_SCHEMA, validateDebrief, parseDebrief, OBSERVED_COMPETENCIES } from '../src/debrief-schema.js';

export const MODEL = 'claude-opus-5-5';
/** US$ per million tokens for MODEL (Anthropic API list prices): input, cache write (5 min), cache read, output. */
export const PRICE = { input: 4, cacheWrite: 5, cacheRead: 0.4, output: 20 };
/** Tool rounds before the agent must answer, and answers rejected before it gives up. */
export const LIMITS = { turns: 12, retries: 1 };

export const SYSTEM = `You draft a debrief of one simulated en-route ATC training session for the instructor, who reviews and edits it before using it. It is a drafting aid, not an assessment.

The first message is an overview of the session. Use the tools to read the findings and the record behind them before you write. The findings are the only judgements: explain them, link them to the events and clearances that led to them, and say what the trainee could do differently. Never add a finding of your own and never give a score, a rating, a grade or a percentage; write counts as "2 of 3", not "2/3".

Every observation cites at least one finding id (F...) plus any timeline event (E), clearance (C), inject (I) or STCA alert (S) ids it rests on, and names the competency of one of the findings it cites. Strengths cite the events, clearances or injects that went well, never a finding. next_focus names one to three competencies to work on next, from: ${OBSERVED_COMPETENCIES.join(', ')}. If the session has no findings, say so and keep the observations empty.

The trainee is identified only by a pseudonymous id; call them "the trainee". Write in plain, operational English for an ATC instructor. Answer with the JSON object only.`;

/** The trainee's pseudonymous id: a salted hash of the name as progress.js groups it (case and spacing ignored). */
export function pseudonymOf(trainee, salt = 'atc-debrief') {
  const key = String(trainee || '').trim().replace(/\s+/g, ' ').toLowerCase();
  return key ? `T-${createHash('sha256').update(`${salt}\n${key}`).digest('hex').slice(0, 8)}` : 'T-unnamed';
}

/** US$ for a usage total, at PRICE. */
export const costOf = u => (u.input * PRICE.input + u.cacheWrite * PRICE.cacheWrite + u.cacheRead * PRICE.cacheRead + u.output * PRICE.output) / 1e6;

/**
 * Run the debrief agent on one record.
 * @param o { client (an Anthropic client, or a mock with beta.messages.create), record, pseudonym, model, log }
 * @returns { ok, debrief | errors, attempts, turns, usage: { input, cacheWrite, cacheRead, output }, cost, sent (every request body) }
 */
export async function runDebrief({ client, record, pseudonym, model = MODEL, log = () => {} }) {
  const ctx = debriefContext(record, { pseudonym });
  const messages = [{ role: 'user', content: `Session overview (JSON):\n${JSON.stringify(ctx.overview, null, 1)}\n\nDraft the debrief.` }];
  const usage = { input: 0, cacheWrite: 0, cacheRead: 0, output: 0 }, sent = [];
  let attempts = 0, turns = 0;
  const done = r => ({ ...r, attempts, turns, usage, cost: costOf(usage), sent });

  while (turns < LIMITS.turns) {
    turns++;
    const body = {
      model, max_tokens: 16000, system: SYSTEM, tools: DEBRIEF_TOOLS, messages: [...messages],
      cache_control: { type: 'ephemeral' },
      output_config: { effort: 'medium', format: { type: 'json_schema', schema: DEBRIEF_SCHEMA } },
      // a declined request is retried on a fallback model chosen by the API (refusal category)
      betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default'
    };
    sent.push(body);
    const res = await client.beta.messages.create(body);
    const u = res.usage || {};
    usage.input += u.input_tokens || 0; usage.cacheWrite += u.cache_creation_input_tokens || 0;
    usage.cacheRead += u.cache_read_input_tokens || 0; usage.output += u.output_tokens || 0;

    if (res.stop_reason === 'refusal') return done({ ok: false, errors: [`Claude declined to write this debrief${res.stop_details && res.stop_details.category ? ` (${res.stop_details.category})` : ''}.`] });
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
    if (attempts > LIMITS.retries) return done({ ok: false, errors: v.errors });
    messages.push({ role: 'user', content: `Your debrief was rejected:\n- ${v.errors.join('\n- ')}\nCorrect these and answer with the whole JSON object again.` });
  }
  return done({ ok: false, errors: [`No answer after ${LIMITS.turns} rounds of tool calls.`] });
}
