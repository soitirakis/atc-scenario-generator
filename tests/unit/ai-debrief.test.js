import { describe, it, expect, vi } from 'vitest';
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import RO from '../../data/RO/index.js';
import { loadCountry } from '../../src/country.js';
import { Sim } from '../../src/sim.js';
import { buildLocalScenario } from '../../src/scenario.js';
import { buildRecord, validateRecord, readImport, bundle, upgradeRecord, SCHEMA_VERSION } from '../../src/records.js';
import { makeSnapshot } from '../../src/link.js';
import { buildDebriefPdf } from '../../src/pdf.js';
import { sha256 } from '../../src/sha256.js';
import * as core from '../../src/debrief-core.js';
import * as lib from '../../scripts/debrief-lib.mjs';
import { PRICES } from '../../scripts/eval-lib.mjs';
import { keyStore, keyHint, KEY_ITEM } from '../../src/ai-key.js';
import { browserClient, apiErrorText, API, ApiError } from '../../src/ai-transport.js';
import { aircraftOf, snapshotFor, SNAPSHOT_SAME_MOMENT_S, approvalLine, approvedOf, approvedForTrainee, APPROVED_HEADING } from '../../src/ai-review.js';
import { pdfText, TRAINING_MARK } from '../../src/pdf.js';
import { validateDebrief } from '../../src/debrief-schema.js';
import { debriefContext } from '../../src/debrief-tools.js';
import { ruleOf } from '../../scripts/eval-lib.mjs';
import { SNAPSHOT_STCA } from '../../src/records.js';
import { reviewFromRun, decide, reviewCounts, reviewStats, reviewLine, editsOf, wordDiff, idsIn, regradeBanner, upgradeReview, validatePreviousDrafts, itemLabel, evidenceTarget, evidenceTime, nearestSnapshot, validateAiDebrief } from '../../src/ai-review.js';
import { regradeRecord, gradingNote } from '../../src/regrade.js';

// The AI debrief in the app (PR A): the shared core, the key, the browser transport, the review and its
// storage. No network: fetch is a mock. The fixture is tests/fixtures/findings-record.json (version 4,
// worked out in tests/unit/findings.test.js); good() is a debrief of it that passes validateDebrief.
const read = f => fs.readFileSync(new URL(`../../${f}`, import.meta.url), 'utf8');
const fixture = JSON.parse(read('tests/fixtures/findings-record.json'));
const C = loadCountry(RO), countries = { RO: C };
const KEY = 'test-key-0123456789-not-real';
const good = () => ({
  summary: 'A busy session: separation was lost once after a late first clearance, and two flights were assumed late.',
  observations: [
    { text: 'The first clearance to the conflicting pair came 40 s after the STCA alert, and separation was still lost at 03:01.', competency: 'Separation & Conflict Resolution', evidence: ['F1', 'S1', 'C4', 'E4'] },
    { text: 'THY2799 was assumed 70 s after it was transferred, past the 60 s limit.', competency: 'Situational Awareness', evidence: ['F2', 'E1', 'C1'] }
  ],
  strengths: [{ text: 'The level request was answered after 30 s.', evidence: ['I4', 'E15'] }],
  next_focus: [{ text: 'Scan for STCA predictions and act on them first.', competency: 'Separation & Conflict Resolution' }]
});
const message = (content, stop = 'end_turn') => ({ id: 'm', type: 'message', role: 'assistant', model: core.DEBRIEF.model, content, stop_reason: stop, usage: { input_tokens: 5000, output_tokens: 400, cache_read_input_tokens: 1000, cache_creation_input_tokens: 0 } });
const reply = (body, status = 200, headers = {}) => ({ ok: status < 300, status, headers: { get: h => headers[h.toLowerCase()] ?? null }, json: async () => body });
/** A fetch that answers with the queued replies in turn and keeps every call. */
const findingsOfFixture = () => JSON.parse(debriefContext(fixture, { pseudonym: 'T-x', regrade: false }).run('list_findings', {}).content);
const fetchOf = (...replies) => { const f = vi.fn(async () => { const r = replies.shift(); if (r instanceof Error) throw r; return r; }); return f; };

describe('the shared core (src/debrief-core.js)', () => {
  it('is used unchanged by the command line: debrief-lib re-exports the same functions', () => {
    for (const k of ['DEBRIEF', 'MODELS', 'SYSTEM', 'runDebrief', 'pseudonymOf', 'idleReason', 'costOf', 'runSummary', 'gradingLines']) expect(lib[k], k).toBe(core[k]);
    expect(Object.keys(lib).filter(k => !(k in core)).sort()).toEqual(['SALT_FILE', 'debriefSalt', 'outputPaths', 'rejectedReport']); // the Node-only part
  });
  it('runs in the browser: no Node module, no DOM, no SDK, no environment', () => {
    for (const f of ['src/debrief-core.js', 'src/sha256.js', 'src/ai-key.js', 'src/ai-transport.js', 'src/ai-review.js', 'src/ai-review-schema.js']) {
      const s = read(f);
      expect(s, f).not.toMatch(/from 'node:|require\(|process\.|@anthropic-ai\/sdk|document\.|window\./);
    }
  });
  it('sha256 is node:crypto\'s, so pseudonyms are the ones the command line gave before', () => {
    for (const t of ['', 'a', 'abc', 'salt\nana pop', 'Ștefan Ionescu', 'x'.repeat(55), 'y'.repeat(56), 'z'.repeat(64), '日本語', '🛫'.repeat(40)]) expect(sha256(t), t).toBe(createHash('sha256').update(t).digest('hex'));
    expect(core.pseudonymOf('  Ana   Pop ', 'fixed-test-salt')).toBe(`T-${createHash('sha256').update('fixed-test-salt\nana pop').digest('hex').slice(0, 8)}`);
  });
  it('one model table for the app, the command line and the eval: Opus 5.5 the default, Sonnet 5.5 the option', () => {
    expect(core.DEBRIEF.model).toBe('claude-opus-5-5');
    expect(Object.keys(core.MODELS)).toEqual(['claude-opus-5-5', 'claude-sonnet-5-5']);
    expect(core.DEBRIEF.price).toBe(core.MODELS['claude-opus-5-5'].price);
    expect(PRICES).toEqual({ 'claude-opus-5-5': { input: 4, cacheWrite: 5, cacheRead: 0.2, output: 20 }, 'claude-sonnet-5-5': { input: 2, cacheWrite: 2.5, cacheRead: 0.2, output: 10 } });
  });
});

describe('the API transport in the browser (src/ai-transport.js)', () => {
  it('sends to the Messages API only, with the key, the SDK\'s API version and the browser-access header', async () => {
    const f = fetchOf(reply(message([{ type: 'text', text: '{}' }])));
    await browserClient({ key: KEY, fetch: f }).messages.create({ model: 'claude-opus-5-5', max_tokens: 10, messages: [] });
    expect(f).toHaveBeenCalledTimes(1);
    const [url, init] = f.mock.calls[0];
    expect(url).toBe('https://api.anthropic.com/v1/messages');
    expect(init).toMatchObject({ method: 'POST', headers: { 'x-api-key': KEY, 'anthropic-version': API.version, 'anthropic-dangerous-direct-browser-access': 'true', 'content-type': 'application/json' } });
    expect(init.body).not.toContain(KEY); // the key is in its header, not in the request
    expect(read('node_modules/@anthropic-ai/sdk/client.js')).toContain(`'anthropic-version': '${API.version}'`); // the version the command line sends
  });
  it('retries a rate limit, an overload or a server error twice, waiting as the API says; not a bad key', async () => {
    const wait = vi.fn(async () => {});
    const f = fetchOf(reply({ error: { type: 'rate_limit_error', message: 'slow down' } }, 429, { 'retry-after': '3' }), reply({ error: { type: 'overloaded_error', message: 'busy' } }, 529), reply(message([])));
    await browserClient({ key: KEY, fetch: f, wait }).messages.create({});
    expect(f).toHaveBeenCalledTimes(3);
    expect(wait.mock.calls.map(c => c[0])).toEqual([3000, 4000]);
    const bad = fetchOf(reply({ error: { type: 'authentication_error', message: 'invalid x-api-key' } }, 401));
    await expect(browserClient({ key: KEY, fetch: bad, wait }).messages.create({})).rejects.toMatchObject({ kind: 'key', status: 401 });
    expect(bad).toHaveBeenCalledTimes(1);
    const always = fetchOf(...[1, 2, 3].map(() => reply({ error: { type: 'api_error', message: 'oops' } }, 500)));
    await expect(browserClient({ key: KEY, fetch: always, wait }).messages.create({})).rejects.toMatchObject({ kind: 'server', status: 500 });
    expect(always).toHaveBeenCalledTimes(3);
  });
  it('clear messages: invalid key, no credit, rate limit, network', async () => {
    const err = async r => { try { await browserClient({ key: KEY, fetch: fetchOf(r, r, r), wait: async () => {} }).messages.create({}); } catch (e) { return e; } };
    const e401 = await err(reply({ error: { type: 'authentication_error', message: 'invalid x-api-key' } }, 401));
    expect(apiErrorText(e401, 'claude-opus-5-5')).toBe('The API key was not accepted (401). Check it in AI settings, or paste a new one.');
    const credit = await err(reply({ error: { type: 'invalid_request_error', message: 'Your credit balance is too low to access the Anthropic API.' } }, 400));
    expect(credit.kind).toBe('credit');
    expect(apiErrorText(credit, 'claude-opus-5-5')).toMatch(/^The Anthropic account has no credit left \(Your credit balance is too low.*\)\. Add credit in the Claude Console, then draft again\.$/);
    expect(apiErrorText(await err(reply({ error: { type: 'rate_limit_error', message: 'x' } }, 429)), 'm')).toBe('Rate limited by the API (429), still after 2 retries. Wait a minute and draft again.');
    const net = await err(new TypeError('Failed to fetch'));
    expect(net).toBeInstanceOf(ApiError);
    expect(apiErrorText(net, 'm')).toBe('Could not reach the Anthropic API (Failed to fetch). Check the connection; a browser extension or a network filter may block api.anthropic.com.');
    expect(apiErrorText(await err(reply({ error: { type: 'permission_error', message: 'no' } }, 403)), 'claude-sonnet-5-5')).toMatch(/^This key may not use claude-sonnet-5-5 \(403\)/);
    expect(() => browserClient({ key: '' })).toThrow('No API key');
  });
  it('the other answers: overloaded, a server error, a refused request, a reply that is not JSON', async () => {
    const err = async (...r) => { try { await browserClient({ key: KEY, fetch: fetchOf(...r), wait: async () => {} }).messages.create({}); } catch (e) { return e; } };
    const over = await err(...[1, 2, 3].map(() => reply({ error: { type: 'overloaded_error', message: 'busy' } }, 529)));
    expect(apiErrorText(over, 'm')).toBe('The API is overloaded at the moment (529), still after 2 retries. Try again in a few minutes.');
    expect(apiErrorText(await err(...[1, 2, 3].map(() => reply({ error: { type: 'api_error', message: 'x' } }, 503))), 'm')).toBe('The API had an error (503), still after 2 retries. Try again later.');
    const bad = await err(reply({ error: { type: 'invalid_request_error', message: 'max_tokens: too large' } }, 400));
    expect([bad.kind, apiErrorText(bad, 'm')]).toEqual(['request', 'The API refused the request (400) (max_tokens: too large).']);
    const notJson = { ok: true, status: 200, headers: { get: () => null }, json: async () => { throw new SyntaxError('x'); } };
    const nj = await err(notJson, notJson, notJson);
    expect([nj.kind, nj.message]).toEqual(['server', 'The API answered with something that is not JSON.']);
    const none = await err(reply(null, 502), reply(null, 502), reply(null, 502));
    expect([none.kind, none.message]).toEqual(['server', 'HTTP 502']);
  });
  it('by default it uses the page\'s fetch, and waits with a timer between retries', async () => {
    vi.useFakeTimers();
    const f = fetchOf(reply({ error: { type: 'rate_limit_error', message: 'x' } }, 429), reply(message([])));
    const was = globalThis.fetch; globalThis.fetch = f;
    try {
      const p = browserClient({ key: KEY }).messages.create({});
      await vi.advanceTimersByTimeAsync(API.backoffMs[0]);
      expect((await p).type).toBe('message');
      expect(f).toHaveBeenCalledTimes(2);
    } finally { globalThis.fetch = was; vi.useRealTimers(); }
  });
  it('runDebrief through it: the same agent as the command line, a tool round, then an answer that passes', async () => {
    const f = fetchOf(reply(message([{ type: 'tool_use', id: 't1', name: 'list_findings', input: {} }], 'tool_use')), reply(message([{ type: 'text', text: JSON.stringify(good()) }])));
    const r = await core.runDebrief({ client: browserClient({ key: KEY, fetch: f }), record: fixture, pseudonym: core.pseudonymOf(fixture.trainee, 'per-draft-salt') });
    expect(r).toMatchObject({ ok: true, turns: 2, attempts: 1, model: 'claude-opus-5-5' });
    const sent = f.mock.calls.map(c => c[1].body).join('\n');
    expect(sent).not.toContain(KEY);
    for (const name of [fixture.trainee, fixture.instructor].filter(Boolean)) expect(sent).not.toContain(name);
    expect(sent).not.toMatch(/data:image\//); // no snapshot
    expect(JSON.parse(f.mock.calls[0][1].body)).toMatchObject({ model: 'claude-opus-5-5', system: core.SYSTEM, output_config: { effort: 'medium' } });
  });
});

describe('wording: flight levels change by a level change, a climb or a descent, never an "altitude change"', () => {
  const ctx = debriefContext(fixture, { pseudonym: 'T-x' });
  const withText = t => { const d = good(); d.observations[1].text = t; return validateDebrief(d, ctx); };
  it('the prompt says so; the validator rejects the altitude wording; the eval counts it under its own rule', () => {
    expect(core.SYSTEM).toContain('For flight levels write "level change", "climb" or "descend", never "altitude change".');
    for (const t of ['THY2799 was assumed after an altitude change, 70 s after it was transferred, past the 60 s limit.', 'THY2799 changed altitude 70 s after it was transferred, past the 60 s limit.', 'The altitude clearance to THY2799 came 70 s after it was transferred, past the 60 s limit.']) {
      const v = withText(t);
      expect(v.ok, t).toBe(false);
      expect(v.errors.filter(e => /never "altitude change"/.test(e)), t).toHaveLength(1);
      expect(ruleOf(v.errors.find(e => /altitude/.test(e)))).toBe('wording');
    }
    expect(withText('THY2799 was assumed 70 s after it was transferred, past the 60 s limit; the level change came later.')).toEqual({ ok: true });
  });
});

describe('the key (src/ai-key.js)', () => {
  const storage = () => { const m = new Map(); return { getItem: k => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)), removeItem: k => m.delete(k), m }; };
  it('kept in memory for this tab by default: nothing stored', () => {
    const s = storage(), k = keyStore(s);
    expect(k.set(` ${KEY} `)).toEqual({ ok: true, msg: 'Key set for this tab only.' });
    expect(k.get()).toBe(KEY);
    expect([...s.m.keys()]).toEqual([]);
    expect(keyStore(s).get()).toBeNull(); // a new tab, or a reload: gone
  });
  it('remembered on this device only when asked; unticking or Forget removes it', () => {
    const s = storage(), k = keyStore(s);
    expect(k.set(KEY, { remember: true }).msg).toBe('Key set and remembered on this device.');
    expect([s.m.get(KEY_ITEM), keyStore(s).get(), k.remembered()]).toEqual([KEY, KEY, true]);
    k.set(KEY, { remember: false });
    expect(s.m.has(KEY_ITEM)).toBe(false);
    k.set(KEY, { remember: true }); k.forget();
    expect([k.get(), s.m.size, keyStore(s).get()]).toEqual([null, 0, null]);
  });
  it('a refused storage, an empty or a mangled key', () => {
    const blocked = { getItem: () => { throw new Error('no'); }, setItem: () => { throw new Error('no'); }, removeItem: () => { throw new Error('no'); } };
    const k = keyStore(blocked);
    expect(k.set(KEY, { remember: true })).toEqual({ ok: true, msg: 'Key set for this tab. This browser does not let the page store it, so it is not remembered.' });
    expect(k.get()).toBe(KEY);
    k.forget();
    expect(k.get()).toBeNull();
    expect(keyStore(null).set('').ok).toBe(false);
    expect(keyStore(null).set('abc def').msg).toMatch(/no spaces/);
    expect(keyHint(KEY)).toBe('…real');
  });
});

describe('the review (src/ai-review.js)', () => {
  const run = { ok: true, debrief: good(), turns: 3, attempts: 2, usage: { input: 9000, cacheWrite: 0, cacheRead: 2000, output: 800 }, cost: 0.0524 };
  const review = () => reviewFromRun(run, { model: 'claude-opus-5-5', date: '2026-12-21T12:00:00.000Z' });
  it('every text of the draft is an item, pending, with its evidence', () => {
    const r = review();
    expect(r).toMatchObject({ model: 'claude-opus-5-5', ok: true, requests: 3, answers: 2, retry: true, cost: 0.0524, validator: { ok: true, errors: [] }, reviewedAt: null });
    expect(r.items.map(x => [x.id, x.kind, x.status, itemLabel(x)])).toEqual([
      ['summary', 'summary', 'pending', 'Summary'], ['observation-1', 'observation', 'pending', 'Observation 1'], ['observation-2', 'observation', 'pending', 'Observation 2'],
      ['strength-1', 'strength', 'pending', 'Strength 1'], ['next_focus-1', 'next_focus', 'pending', 'Next focus 1']]);
    expect(r.items[1]).toMatchObject({ evidence: ['F1', 'S1', 'C4', 'E4'], competency: 'Separation & Conflict Resolution' });
    expect(validateAiDebrief(r)).toEqual([]);
  });
  it('accept, edit (marked, not validated again), delete, undo; finished only when nothing is pending', () => {
    let r = review();
    r = decide(r, 'summary', 'accept', { at: 't1' });
    r = decide(r, 'observation-1', 'edit', { text: 'My own words, with any number: 999.', at: 't2' });
    r = decide(r, 'observation-2', 'edit', { text: r.items[2].original, at: 't3' }); // the AI's text back while pending: an accept
    r = decide(r, 'strength-1', 'delete', { at: 't4' });
    expect(r.items.map(x => x.status)).toEqual(['accepted', 'edited', 'accepted', 'deleted', 'pending']);
    expect(r.items[1]).toMatchObject({ text: 'My own words, with any number: 999.', history: [{ at: 't2', action: 'edit', text: 'My own words, with any number: 999.' }] });
    expect(r.items[2].history).toEqual([{ at: 't3', action: 'accept' }]);
    expect(r.items[1].original).toBe(good().observations[0].text);
    expect([r.reviewedAt, reviewCounts(r)]).toEqual([null, { pending: 1, accepted: 2, edited: 1, deleted: 1 }]);
    expect(reviewStats(r).finished).toBe(false);
    r = decide(r, 'next_focus-1', 'accept', { at: 't5' });
    expect([r.reviewedAt, reviewStats(r).finished]).toEqual(['t5', true]);
    expect(validateAiDebrief(r)).toEqual([]);
    expect(() => decide(r, 'summary', 'edit', { text: '  ' })).toThrow(/cannot be empty/);
    expect(() => decide(r, 'nope', 'accept')).toThrow('No item nope');
    expect(() => decide(r, 'summary', 'approve')).toThrow('Unknown decision approve.');
  });
  it('edit history: every saved version and the undo, with their times; "edited 2×"; the counter and its totals', () => {
    let r = review();
    r = decide(r, 'observation-1', 'edit', { text: 'First version.', at: '2026-12-21T12:01:00.000Z' });
    r = decide(r, 'observation-1', 'edit', { text: 'Second version.', at: '2026-12-21T12:02:00.000Z' });
    expect(decide(r, 'observation-1', 'edit', { text: 'Second version.', at: 'later' })).toBe(r); // nothing changed: not recorded
    r = decide(r, 'observation-1', 'undo', { at: '2026-12-21T12:03:00.000Z' });
    expect(r.items[1]).toMatchObject({ status: 'pending', text: good().observations[0].text });
    r = decide(r, 'observation-1', 'edit', { text: 'Third version.', at: '2026-12-21T12:04:00.000Z' });
    r = decide(r, 'observation-2', 'edit', { text: 'Other words.', at: '2026-12-21T12:05:00.000Z' });
    expect(r.items[1].history).toEqual([
      { at: '2026-12-21T12:01:00.000Z', action: 'edit', text: 'First version.' }, { at: '2026-12-21T12:02:00.000Z', action: 'edit', text: 'Second version.' },
      { at: '2026-12-21T12:03:00.000Z', action: 'undo' }, { at: '2026-12-21T12:04:00.000Z', action: 'edit', text: 'Third version.' }]);
    expect([editsOf(r.items[1]), editsOf(r.items[2]), editsOf(r.items[0])]).toEqual([3, 1, 0]);
    r = decide(decide(decide(r, 'summary', 'accept'), 'strength-1', 'delete'), 'next_focus-1', 'accept');
    expect(reviewStats(r)).toEqual({ items: 5, pending: 0, accepted: 2, edited: 2, deleted: 1, acceptedAsWritten: 2, edits: 4, editedItems: 2, finished: true, historyRecorded: true });
    expect(reviewLine(r)).toBe('5 items: 2 accepted, 2 edited, 1 deleted, 0 pending · 4 edits on 2 items');
    expect(reviewLine(review())).toBe('5 items: 0 accepted, 0 edited, 0 deleted, 5 pending · 0 edits on 0 items');
    expect(validateAiDebrief(r)).toEqual([]);
    // an edit back to the AI's text after other edits: accepted, and the edit is kept
    const back = decide(r, 'observation-2', 'edit', { text: r.items[2].original, at: 't' });
    expect([back.items[2].status, editsOf(back.items[2])]).toEqual(['accepted', 2]);
  });
  it('a draft made before the edit history (editedAt, no history): its edit counted, and the counter says the history was not recorded', () => {
    const r = review(), legacy = { ...r, reviewedAt: 't9', items: r.items.map(({ history, ...it }, k) => (k === 1 ? { ...it, text: 'My words.', status: 'edited', editedAt: '2026-12-21T18:27:00.000Z' } : { ...it, status: k === 3 ? 'deleted' : 'accepted' })) };
    expect(validateAiDebrief(legacy)[0]).toMatch(/unknown field editedAt/); // as stored then
    const up = upgradeReview(legacy);
    expect(up.historyRecorded).toBe(false);
    expect(up.items[1].history).toEqual([{ at: '2026-12-21T18:27:00.000Z', action: 'edit', text: 'My words.' }]);
    expect(up.items[0].history).toEqual([]);
    expect(validateAiDebrief(up)).toEqual([]);
    expect(upgradeReview(up)).toBe(up); // once
    expect(upgradeReview(review())).toEqual(review()); // a draft made now is not touched
    expect(reviewLine(legacy)).toBe('5 items: 3 accepted, 1 edited, 1 deleted, 0 pending · edit history not recorded for this draft (1 edit counted, one per edited item)');
    // decisions after that are recorded as usual; the note stays, the history is still incomplete
    const more = decide(up, 'observation-1', 'edit', { text: 'My words, again.', at: 't10' });
    expect([editsOf(more.items[1]), reviewStats(more).historyRecorded]).toEqual([2, false]);
    expect(validateAiDebrief({ ...review(), historyRecorded: true })).toEqual(['aiDebrief.historyRecorded is only there, false, for a draft made before the edit history.']);
  });
  it('earlier drafts (Draft again): each one kept whole, checked like the current one', () => {
    expect(validatePreviousDrafts(undefined)).toEqual([]);
    expect(validatePreviousDrafts([review(), reviewFromRun({ ok: false, errors: ['x'], usage: {} }, { model: 'm', date: 'd' })])).toEqual([]);
    expect(validatePreviousDrafts([{ ...review(), apiKey: KEY }])).toEqual(['aiDebriefPrevious 1: aiDebrief: unknown field apiKey.']);
    expect(validatePreviousDrafts([null])).toEqual(['aiDebriefPrevious 1: a draft, not null.']);
    expect(validatePreviousDrafts('x')).toEqual(['aiDebriefPrevious must be a list of earlier drafts.']);
  });
  it('the changes between the AI\'s text and the final one, word by word', () => {
    expect(wordDiff('Separation was lost at 03:01 after a late clearance.', 'Separation was lost at 03:01 after a clearance that came late.')).toEqual([
      { op: 'same', text: 'Separation was lost at 03:01 after a ' }, { op: 'del', text: 'late clearance.' }, { op: 'ins', text: 'clearance that came late.' }]);
    expect(wordDiff('same text', 'same text')).toEqual([{ op: 'same', text: 'same text' }]);
    expect(wordDiff('', 'new')).toEqual([{ op: 'ins', text: 'new' }]);
    expect(idsIn('The alert (S1) and F1, then C4 and F1 again; not FL350 or 03:01.')).toEqual(['S1', 'F1', 'C4']);
  });
  it('the re-grading banner: once, from the system, for a record graded by an older engine; none for one graded now', () => {
    const old = JSON.parse(read('tests/eval/golden/los.json'));
    const b = regradeBanner(regradeRecord(old));
    expect(b.title).toBe('Saved by an older version: findings re-graded with current rules.');
    // for the instructor: what changed in the rules, no change numbers, and check it yourself
    expect(b.lines).toEqual(['CB cell and deviations · AFR1628: graded by an older version of the rules, and the record does not hold what is needed to grade it again. Since then: a request now counts as answered by a reply or by a clearance on what was asked (any level clearance for a level request), timed to that transmission; a deviation less than 30 s after its request no longer counts against the trainee; for a CB cell, deviation requests from any of the trainee\'s aircraft near the cell now count, not only the flight the inject names. Check this inject yourself.']);
    const busy2 = regradeBanner(regradeRecord(JSON.parse(read('tests/eval/golden/busy2.json'))));
    expect(busy2.lines.slice(0, 2)).toEqual([
      'Level bust · THY1667: was not met (not re-cleared within 60 s); with the current rules not graded, because THY1667 was not on your frequency (transferred at 09:53, before the inject fired at 10:00). The rules changed: an inject on one aircraft is no longer graded when that aircraft was not on the trainee\'s frequency or left before it could be answered.',
      'Level request · DLH753: was not met (not answered within 60 s); with the current rules met (answered after 14 s (climb FL380)). The rules changed: a request now counts as answered by a reply or by a clearance on what was asked (any level clearance for a level request), timed to that transmission; a deviation less than 30 s after its request no longer counts against the trainee.']);
    expect(busy2.lines[2]).toMatch(/^CB cell and deviations · RYR413: .* Check this inject yourself\.$/);
    for (const l of [...b.lines, ...busy2.lines]) expect(l).not.toMatch(/#\d|version \d/);
    expect(regradeBanner(regradeRecord(JSON.parse(read('tests/eval/golden/gen-routine-ner.json'))))).toBeNull();
    expect(core.SYSTEM).toContain('do not mention re-grading, older engines or record versions in the summary, observations, strengths or focus items');
  });
  it('a run with no draft keeps only why: the validator\'s reasons, or the API error in plain words', () => {
    const failed = reviewFromRun({ ok: false, errors: ['Observation 1: "F99" is not a finding or an event in this record.'], turns: 4, attempts: 2, usage: {}, cost: 0.1 }, { model: 'm', date: 'd' });
    expect(failed).toMatchObject({ ok: false, items: [], validator: { ok: false, errors: ['Observation 1: "F99" is not a finding or an event in this record.'] } });
    expect(reviewFromRun({ ok: false, errors: ['The API request failed: x'], usage: {} }, { model: 'm', date: 'd', errors: ['The API key was not accepted (401).'] }).validator.errors).toEqual(['The API key was not accepted (401).']);
  });
  it('evidence points at its line: F a finding, E the timeline, C a clearance, I an inject, S the finding that rests on it', () => {
    expect(['F2', 'E4', 'C4', 'I4', 'S1', 'X9'].map(id => evidenceTarget(fixture, id))).toEqual([
      { list: 'findings', id: 'F2' }, { list: 'timeline', id: 'E4' }, { list: 'clearances', id: 'C4' }, { list: 'injects', id: 'I4' }, { list: 'findings', id: 'F1', via: 'S1' }, null]);
    expect(evidenceTime(fixture, 'E4')).toBe(fixture.timeline.find(e => e.id === 'E4').t);
    expect(evidenceTime(fixture, 'F99')).toBeNull();
  });
  it('the picture for a clicked id: that moment within 30 s, otherwise only the nearest, said so; the aircraft to mark', () => {
    const snaps = [{ t: 20, kind: 'stca', label: 'STCA a', image: 'x', w: 1, h: 1 }, { t: 180, kind: 'inject', label: 'CB cell and deviations · THY2799 fired', image: 'y', w: 1, h: 1 }];
    const rec = { ...fixture, snapshots: snaps, timeline: [...fixture.timeline, { id: 'E90', t: 1, text: 'STCA ROT344 / UAE1839', cls: '' }, { id: 'E91', t: 60, text: 'x', cls: '' }, { id: 'E92', t: 900, text: 'x', cls: '' }] };
    expect(SNAPSHOT_SAME_MOMENT_S).toBe(30);
    expect(snapshotFor(rec, 'E90')).toMatchObject({ at: 1, dt: 19, sameMoment: true, aircraft: ['ROT344', 'UAE1839'], snap: { label: 'STCA a' } });
    expect(snapshotFor(rec, 'E91')).toMatchObject({ at: 60, dt: -40, sameMoment: false, snap: { t: 20 } }); // 40 s away: the nearest, not that moment
    expect(snapshotFor(rec, 'E92')).toMatchObject({ at: 900, snap: null, dt: null, sameMoment: false });
    expect(snapshotFor(rec, 'X1')).toBeNull();
    expect(['F1', 'S1', 'C4', 'I4', 'E1', 'E99'].map(id => aircraftOf(fixture, id))).toEqual([
      findingsOfFixture()[0].aircraft, [fixture.alerts[0].a, fixture.alerts[0].b], [fixture.clearances.find(c => c.id === 'C4').cs], String(fixture.injects.find(i => i.id === 'I4').target).split(' / '), fixture.timeline[0].text.match(/\b[A-Z]{3}\d{1,4}[A-Z]{0,2}\b/g), []]);
  });
  it('the nearest radar snapshot, within 5 minutes', () => {
    const rec = { ...fixture, snapshots: [{ t: 100, kind: 'inject', label: 'a', image: 'data:image/jpeg;base64,AA', w: 1, h: 1 }, { t: 700, kind: 'los', label: 'b', image: 'data:image/jpeg;base64,BB', w: 1, h: 1 }] };
    const at = t => ({ ...rec, timeline: [...rec.timeline, { id: 'E99', t, text: 'x', cls: '' }] });
    expect(nearestSnapshot(at(150), 'E99').label).toBe('a');
    expect(nearestSnapshot(at(600), 'E99').label).toBe('b');
    expect(nearestSnapshot(at(1100), 'E99')).toBeNull();
    expect(nearestSnapshot(fixture, 'E4')).toBeNull(); // no snapshots
  });
  it('stored shape: only the known fields; anything else (an API key for one) is refused', () => {
    expect(validateAiDebrief(null)).toEqual([]);
    expect(validateAiDebrief({ ...review(), apiKey: KEY })).toEqual(['aiDebrief: unknown field apiKey.']);
    expect(validateAiDebrief({ ...review(), items: [{ ...review().items[0], key: KEY }] })).toEqual(['aiDebrief item 1: unknown field key.']);
    expect(validateAiDebrief({ ...review(), usage: { ...review().usage, key: KEY } })).toEqual(['aiDebrief.usage must be { input, cacheWrite, cacheRead, output }.']);
    expect(validateAiDebrief({ ...review(), items: [{ ...review().items[0], status: 'maybe' }] })[0]).toMatch(/^aiDebrief item 1: id, kind/);
    expect(validateAiDebrief({ ...review(), items: [{ ...review().items[0], status: 'edited' }] })).toEqual(['aiDebrief item 1: an edited item needs its edit in the history.']);
    expect(validateAiDebrief({ ...review(), items: [{ ...review().items[0], history: [{ at: 't', action: 'edit', text: 'x', key: KEY }] }] })[0]).toMatch(/^aiDebrief item 1: history must be a list of \{ at, action/);
    expect(validateAiDebrief({ ...review(), items: [{ ...review().items[0], history: [{ at: 't', action: 'approve' }] }] })[0]).toMatch(/history must be/);
    expect(validateAiDebrief([])).toEqual(['aiDebrief must be null or an object.']);
    expect(validateAiDebrief({})).toEqual(['aiDebrief needs model, date, ok, requests, answers, retry and cost.', 'aiDebrief.usage must be { input, cacheWrite, cacheRead, output }.', 'aiDebrief.validator must be { ok, errors }.', 'aiDebrief.reviewedAt must be a date or null.', 'aiDebrief.items must be a list.']);
    expect(validateAiDebrief({ ...review(), items: [null, { ...review().items[0], text: 'x'.repeat(4001), evidence: ['F1', 'nope'] }] })).toEqual(['aiDebrief item 1: not an object.', 'aiDebrief item 2: text and original must be text (at most 4000 characters edited).', 'aiDebrief item 2: evidence must be a list of record ids.']);
  });
});

describe('storage in the session record (version 6), and where the key never goes', () => {
  const session = () => {
    const sim = new Sim(C);
    sim.load(buildLocalScenario(C, { sector: 'ARG', difficulty: 'intermediate', duration: 20, seed: 4127, objective: 'x' }));
    for (let i = 0; i < 300; i++) sim.step();
    return sim;
  };
  const sim = session(), rec = JSON.parse(JSON.stringify(buildRecord(sim, { country: 'RO', trainee: 'Ana Pop', instructor: 'I. Ionescu', savedAt: '2026-12-21T12:00:00.000Z' })));
  const withReview = () => {
    let r = reviewFromRun({ ok: true, debrief: good(), turns: 2, attempts: 1, usage: { input: 1, cacheWrite: 0, cacheRead: 0, output: 1 }, cost: 0.01 }, { model: 'claude-sonnet-5-5', date: '2026-12-21T12:05:00.000Z' });
    r = decide(decide(r, 'summary', 'accept'), 'observation-1', 'edit', { text: 'Edited once.' });
    r = decide(decide(r, 'observation-1', 'edit', { text: 'Edited by me.' }), 'observation-2', 'undo');
    return { ...rec, aiDebrief: r };
  };
  it('a record saved now has aiDebrief null; older versions open with null', () => {
    expect([rec.schemaVersion, rec.aiDebrief]).toEqual([SCHEMA_VERSION, null]);
    const { aiDebrief, ...v5 } = { ...rec, schemaVersion: 5 };
    expect(upgradeRecord(v5)).toMatchObject({ schemaVersion: SCHEMA_VERSION, aiDebrief: null, savedVersion: 5 });
    expect(validateRecord(fixture, countries).record.aiDebrief).toBeNull();
  });
  it('the review is kept as it was left: through validation, export and import', () => {
    const r = withReview(), v = validateRecord(JSON.parse(JSON.stringify(r)), countries);
    expect(v.ok).toBe(true);
    expect(v.record.aiDebrief).toEqual(r.aiDebrief);
    const back = readImport(JSON.parse(JSON.stringify(bundle([r]))), countries);
    expect(back.records[0].aiDebrief.items.map(x => x.status)).toEqual(['accepted', 'edited', 'pending', 'pending', 'pending']);
    expect(back.records[0].aiDebrief.items[1].history.map(h => [h.action, h.text])).toEqual([['edit', 'Edited once.'], ['edit', 'Edited by me.']]);
    expect(back.records[0].aiDebrief.items[2].history.map(h => h.action)).toEqual(['undo']);
  });
  it('a record holding a draft made before the edit history, and earlier drafts, imports; the draft is converted', () => {
    const r = withReview(), legacy = { ...r.aiDebrief, items: r.aiDebrief.items.map(({ history, ...it }) => (it.status === 'edited' ? { ...it, editedAt: '2026-12-21T18:27:00.000Z' } : it)) };
    const back = readImport(JSON.parse(JSON.stringify(bundle([{ ...r, aiDebrief: legacy, aiDebriefPrevious: [r.aiDebrief] }]))), countries);
    expect(back.errors).toEqual([]);
    expect(back.records[0].aiDebrief).toMatchObject({ historyRecorded: false, items: expect.arrayContaining([expect.objectContaining({ status: 'edited', history: [{ at: '2026-12-21T18:27:00.000Z', action: 'edit', text: 'Edited by me.' }] })]) });
    expect(back.records[0].aiDebriefPrevious).toEqual([r.aiDebrief]);
  });
  it('an imported record carrying a key in its review is refused', () => {
    const bad = withReview(); bad.aiDebrief = { ...bad.aiDebrief, apiKey: KEY };
    const r = readImport(JSON.parse(JSON.stringify(bundle([bad]))), countries);
    expect(r.records).toEqual([]);
    expect(r.errors).toEqual(['Record 1: aiDebrief: unknown field apiKey.']);
  });
  it('snapshots: an STCA kind, aircraft marks kept; at most SNAPSHOT_STCA STCA pictures; marks checked', () => {
    const img = JSON.parse(read('tests/fixtures/session-record.json')).snapshots[0].image;
    const snap = (t, kind, more = {}) => ({ t, kind, label: `${kind} ${t}`, image: img, w: 240, h: 150, ...more });
    const built = JSON.parse(JSON.stringify(buildRecord(sim, { country: 'RO', trainee: '', snapshots: [snap(1, 'stca', { marks: [{ cs: 'ROT344', x: 10, y: 20 }] }), snap(30, 'inject')] })));
    expect(built.snapshots.map(s => [s.kind, s.marks])).toEqual([['stca', [{ cs: 'ROT344', x: 10, y: 20 }]], ['inject', undefined]]);
    expect(validateRecord(built, countries).ok).toBe(true);
    expect(SNAPSHOT_STCA).toBe(8);
    const many = { ...built, snapshots: Array.from({ length: 9 }, (_, k) => snap(k * 20, 'stca')) };
    expect(validateRecord(many, countries).errors).toEqual(['At most 8 snapshots are STCA alerts.']);
    expect(validateRecord({ ...built, snapshots: [snap(1, 'stca', { marks: [{ cs: 'X', x: 1 }] })] }, countries).errors).toEqual(['Snapshot 1: marks must be a list of { cs, x, y }.']);
  });
  it('the key is in none of: the record, an export, the PDF, the trainee snapshot, the logs', () => {
    const k = keyStore(null); k.set(KEY);
    const r = withReview(), txt = [JSON.stringify(r), JSON.stringify(bundle([r])), buildDebriefPdf(r, { compress: false, countryName: 'Romania' }).output(), JSON.stringify(makeSnapshot(sim)), JSON.stringify(sim.logs)].join('\n');
    expect(txt).not.toContain(KEY);
    expect(k.get()).toBe(KEY); // it was set all along
  });
  it('the key handling stays in two modules: only ai-key.js stores it, only ai-transport.js sends it', () => {
    const files = fs.readdirSync(new URL('../../src/', import.meta.url), { recursive: true }).filter(f => /\.js$/.test(f));
    expect(files.filter(f => /localStorage|KEY_ITEM/.test(read(`src/${f}`)) && /KEY_ITEM|anthropicKey/.test(read(`src/${f}`)))).toEqual(['ai-key.js']);
    expect(files.filter(f => /x-api-key/.test(read(`src/${f}`)))).toEqual(['ai-transport.js']);
    expect(files.filter(f => /api\.anthropic\.com/.test(read(`src/${f}`)) && f !== 'ai-transport.js')).toEqual([]);
  });
});

describe('PR B: the approved AI debrief in the PDF and the trainee window', () => {
  const WINANSI = { '\x95': '•', '\x96': '–', '\x97': '—', '\x92': '’' };
  const textOf = out => [...out.matchAll(/\(((?:\\.|[^\\)])*)\) Tj/g)].map(m => m[1].replace(/\\(.)/g, '$1').replace(/[\x80-\x9f]/g, c => WINANSI[c] || c)).join(' ');
  const sim = new Sim(C);
  sim.load(buildLocalScenario(C, { sector: 'ARG', difficulty: 'intermediate', duration: 20, seed: 4127, objective: 'x' }));
  while (!sim.ended) sim.step();
  const rec = JSON.parse(JSON.stringify(buildRecord(sim, { country: 'RO', trainee: 'Ana Pop', savedAt: '2026-12-21T12:00:00.000Z' })));
  const draft = () => reviewFromRun({ ok: true, debrief: good(), turns: 3, attempts: 1, usage: { input: 1, cacheWrite: 0, cacheRead: 0, output: 1 }, cost: 0.05 }, { model: 'claude-opus-5-5', date: '2026-12-21T12:05:00.000Z' });
  const reviewed = () => {
    let r = draft();
    r = decide(r, 'summary', 'accept');
    r = decide(r, 'observation-1', 'edit', { text: 'First try.' });
    r = decide(r, 'observation-1', 'edit', { text: 'The first clearance came after the alert; discuss acting on the first alert.' });
    r = decide(r, 'observation-2', 'accept');
    r = decide(r, 'strength-1', 'delete');
    return r;
  };
  it('the line: "AI draft: N items, X accepted as written, Y edited (Z edits), W deleted"; pending left out, said so', () => {
    expect(approvalLine(reviewed())).toBe('AI draft: 5 items, 2 accepted as written, 1 edited (2 edits), 1 deleted; 1 pending, left out');
    expect(approvalLine(decide(reviewed(), 'next_focus-1', 'accept'))).toBe('AI draft: 5 items, 3 accepted as written, 1 edited (2 edits), 1 deleted');
    // an edit later undone still counts, as in the app's counter: observation 2 edited, undone, then accepted as written
    let undone = decide(decide(decide(reviewed(), 'observation-2', 'edit', { text: 'Tried other words.' }), 'observation-2', 'undo'), 'observation-2', 'accept');
    undone = decide(undone, 'next_focus-1', 'accept');
    expect(approvalLine(undone)).toBe('AI draft: 5 items, 3 accepted as written, 1 edited (3 edits), 1 deleted');
    expect(reviewLine(undone)).toBe('5 items: 3 accepted, 1 edited, 1 deleted, 0 pending · 3 edits on 2 items');
    const legacy = { ...draft(), items: draft().items.map(({ history, ...it }, k) => (k === 1 ? { ...it, text: 'x', status: 'edited', editedAt: 't' } : { ...it, status: 'accepted' })) };
    expect(approvalLine(legacy)).toBe('AI draft: 5 items, 4 accepted as written, 1 edited (1 edit counted; edit history not recorded), 0 deleted');
  });
  it('only accepted and edited items get out: never a pending or deleted one, an original, the history or the evidence', () => {
    const a = approvedOf(reviewed());
    expect(a).toMatchObject({ heading: APPROVED_HEADING, model: 'claude-opus-5-5', date: '2026-12-21T12:05:00.000Z', pending: 1 });
    expect(a.items.map(x => [x.label, x.edited])).toEqual([['Summary', false], ['Observation 1', true], ['Observation 2', false]]);
    expect(JSON.stringify(a)).not.toMatch(/First try|original|history|evidence|Scan for STCA predictions|The level request was answered/);
    expect(approvedOf(null)).toBeNull();
    expect(approvedOf(reviewFromRun({ ok: false, errors: ['x'], usage: {} }, { model: 'm', date: 'd' }))).toBeNull();
  });
  it('the PDF: the heading, model and date, the line, the approved items (edited marked), the pending note; the training mark on every page', () => {
    const r = { ...rec, aiDebrief: reviewed() }, doc = buildDebriefPdf(r, { compress: false, countryName: 'Romania' }), t = textOf(doc.output());
    for (const s of [APPROVED_HEADING, 'Claude Opus 5.5, drafted 2026-12-21 12:05 UTC.', 'AI draft: 5 items, 2 accepted as written, 1 edited (2 edits), 1 deleted; 1 pending, left out.',
      '1 item was still pending when this PDF was made, and is left out. Finish the review in the app to include it.', 'Observation 1 · Separation & Conflict Resolution · edited by instructor',
      'The first clearance came after the alert; discuss acting on the first alert.', good().summary, good().observations[1].text]) expect(t, s).toContain(pdfText(s));
    for (const s of ['First try.', good().observations[0].text, good().strengths[0].text, good().next_focus[0].text]) expect(t, s).not.toContain(pdfText(s));
    const pages = doc.getNumberOfPages(), marks = t.split(TRAINING_MARK).length - 1;
    expect(marks).toBeGreaterThanOrEqual(pages + 1); // every page's footer, and the header
    expect(t.indexOf(pdfText(APPROVED_HEADING))).toBeLessThan(t.indexOf('Instructor remarks'));
    const none = textOf(buildDebriefPdf(rec, { compress: false, countryName: 'Romania' }).output());
    expect(none).not.toContain(pdfText(APPROVED_HEADING)); // no draft, no section
    const allDeleted = { ...rec, aiDebrief: draft().items.reduce((x, it) => decide(x, it.id, 'delete'), draft()) };
    expect(textOf(buildDebriefPdf(allDeleted, { compress: false }).output())).toContain('No item was approved.');
  });
  it('the trainee window: nothing until the review is finished; then the approved text only, labelled; never the key', () => {
    expect(approvedForTrainee(reviewed())).toBeNull(); // one item still pending
    const done = decide(reviewed(), 'next_focus-1', 'delete');
    const a = approvedForTrainee(done);
    expect(a).toEqual({ heading: APPROVED_HEADING, model: 'claude-opus-5-5', date: '2026-12-21T12:05:00.000Z', items: [
      { label: 'Summary', text: good().summary, edited: false }, { label: 'Observation 1', text: 'The first clearance came after the alert; discuss acting on the first alert.', edited: true },
      { label: 'Observation 2', text: good().observations[1].text, edited: false }] });
    const k = keyStore(null); k.set(KEY);
    const snap = makeSnapshot(sim, { ai: a });
    expect(snap.ai).toEqual(a);
    expect(JSON.stringify(snap)).not.toContain(KEY);
    expect(JSON.stringify(snap)).not.toMatch(/First try|Scan for STCA predictions/);
    expect(makeSnapshot(sim, { ai: null }).ai).toBeNull();
    const live = new Sim(C); live.load(buildLocalScenario(C, { sector: 'ARG', difficulty: 'intermediate', duration: 20, seed: 4127, objective: 'x' }));
    expect(makeSnapshot(live, { ai: a }).ai).toBeNull(); // only after the session has ended
  });
});
