import { test, expect } from '@playwright/test';
import { open } from './load.js';
import fs from 'node:fs';

// The AI debrief in the app, with the Anthropic API mocked by route interception: no request leaves the
// machine. The mock answers like the API: first a tool call (list_findings), then a debrief built from
// the findings the tool returned, so it passes validateDebrief for whatever session the test plays.
const KEY = 'e2e-test-key-7f3a9c21-not-a-real-key';
const API = 'https://api.anthropic.com/v1/messages';

/** Route the API. mode 'good' drafts a valid debrief, 'bad' one citing a finding that does not exist (rejected twice). */
async function mockApi(page, mode = 'good') {
  const calls = [];
  await page.route('https://api.anthropic.com/**', async route => {
    const req = route.request(), body = JSON.parse(req.postData() || '{}');
    calls.push({ url: req.url(), headers: req.headers(), body });
    const results = body.messages.flatMap(m => (Array.isArray(m.content) ? m.content : [])).filter(c => c.type === 'tool_result');
    const msg = (content, stop) => ({ id: `m${calls.length}`, type: 'message', role: 'assistant', model: body.model, content, stop_reason: stop, usage: { input_tokens: 6000, output_tokens: 500, cache_read_input_tokens: 2000, cache_creation_input_tokens: 0 } });
    let out;
    if (!results.length) out = msg([{ type: 'tool_use', id: 'tu1', name: 'list_findings', input: {} }], 'tool_use');
    else {
      const f = JSON.parse(results[0].content), first = f[0];
      const debrief = mode === 'bad'
        ? { summary: 'A session with findings.', observations: [{ text: 'This rests on F99.', competency: 'Situational Awareness', evidence: ['F99'] }], strengths: [], next_focus: [] }
        : {
          summary: first ? `The record holds findings for the instructor to review, led by ${first.label.toLowerCase()}.` : 'The record holds no findings.',
          observations: first ? [{ text: `The record shows this finding and what it rests on (${[first.id, ...first.rests_on].join(', ')}).`, competency: first.competency, evidence: [first.id, ...first.rests_on] }] : [],
          strengths: [],
          next_focus: first ? [{ text: 'Keep the scan going and act on the earliest warning.', competency: first.competency }] : []
        };
      out = msg([{ type: 'text', text: JSON.stringify(debrief) }], 'end_turn');
    }
    await route.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify(out) });
  });
  return calls;
}
const finish = page => page.evaluate(() => { const s = window.__sim; while (!s.ended) s.step(); });
/** Play a session with one clearance (controller input) or none (idle), to the debrief. */
async function endSession(page, { input = true } = {}) {
  await page.locator('#traineeName').fill('Ana Pop');
  await page.locator('#instructorName').fill('I. Ionescu');
  await page.locator('#pausedStart').click();
  if (input) await page.evaluate(() => { const s = window.__sim, a = s.ac.find(x => x.ctl === 'ass'); s.clearLevel(a.id, a.cfl - 20); });
  await finish(page);
  await expect(page.locator('#debrief')).toBeVisible();
}
async function addKey(page, { remember = false } = {}) {
  await page.locator('#debAi [data-act="key"]').click();
  await expect(page.locator('#aiKeyDlg')).toBeVisible();
  await page.locator('#aiKeyInput').fill(KEY);
  if (remember) await page.locator('#aiKeyRemember').check();
  await page.locator('#aiKeySave').click();
  await expect(page.locator('#aiKeyDlg')).toBeHidden();
}
const stored = page => page.evaluate(() => JSON.stringify({ ...localStorage }));
const noOverflow = page => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
/** Every request the page makes, to check where the key goes. */
const watch = page => { const r = []; page.on('request', q => r.push({ url: q.url(), headers: q.headers(), body: q.postData() || '' })); return r; };

test('no key: the draft button is hidden, with how to add one; the key stays in memory for the tab', async ({ page }) => {
  const calls = await mockApi(page);
  await open(page, '/');
  await endSession(page);
  await expect(page.locator('#debAi')).toContainText('Add your Anthropic API key to draft one');
  await expect(page.locator('#debAi [data-act="draft"]')).toHaveCount(0);
  await addKey(page);
  await expect(page.locator('#debAi [data-act="draft"]')).toBeVisible();
  await expect(page.locator('#aiNotice')).toHaveText('Sends the findings, events, clearances and a pseudonymous trainee ID to Anthropic (Claude Opus 5.5). No names, remarks or snapshots.');
  expect(await stored(page)).not.toContain(KEY); // not remembered: memory only
  await page.reload();
  await page.evaluate(() => { const s = window.__sim; while (!s.ended) s.step(); });
  await expect(page.locator('#debAi')).toContainText('Add your Anthropic API key'); // gone with the reload
  expect(calls).toHaveLength(0);
});

test('remember on this device, with the warning; Forget key removes it', async ({ page }) => {
  await mockApi(page);
  await open(page, '/');
  await endSession(page);
  await page.locator('#debAi [data-act="key"]').click();
  await expect(page.locator('#aiKeyWarn')).toBeHidden();
  await page.locator('#aiKeyRemember').check();
  await expect(page.locator('#aiKeyWarn')).toContainText('Do not remember it on a shared or public computer');
  await page.locator('#aiKeyInput').fill(KEY);
  await page.locator('#aiKeySave').click();
  expect(await stored(page)).toContain(KEY);
  await page.locator('#debAi [data-act="key"]').click();
  await expect(page.locator('#aiKeyState')).toHaveText('A key is set and remembered on this device. Paste a new one to replace it.');
  await page.locator('#aiKeyForget').click();
  expect(await stored(page)).not.toContain(KEY);
  await expect(page.locator('#debAi')).toContainText('Add your Anthropic API key');
});

test('a draft appears; accept, edit and delete; evidence jumps to its line; reopening from History keeps the decisions', async ({ page }, info) => {
  const calls = await mockApi(page), requests = watch(page), errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await open(page, '/');
  await endSession(page);
  await addKey(page);
  await page.locator('#debAi [data-act="draft"]').click();
  await expect(page.locator('#debAi .ai-item').first()).toBeVisible();
  await expect(page.locator('#debCard')).toHaveClass(/wide/);
  // the model, requests, retry and cost, and every item pending
  await expect(page.locator('#debAi')).toContainText('Claude Opus 5.5 · 2 requests · retry: no · US$');
  const items = page.locator('#debAi .ai-item');
  const n = await items.count();
  expect(n).toBeGreaterThanOrEqual(2);
  for (let k = 0; k < n; k++) await expect(items.nth(k)).toHaveAttribute('data-status', 'pending');
  // what went to the API: the key in its header, to api.anthropic.com only; no names
  expect(calls.length).toBe(2);
  expect(calls[0].headers['x-api-key']).toBe(KEY);
  expect(calls[0].headers['anthropic-dangerous-direct-browser-access']).toBe('true');
  expect(JSON.stringify(calls.map(c => c.body))).not.toMatch(/Ana Pop|Ionescu|data:image/);
  for (const r of requests.filter(q => JSON.stringify(q).includes(KEY))) expect(r.url).toBe(API);

  const summary = page.locator('#debAi .ai-item[data-item="summary"]');
  await summary.locator('[data-act="accept"]').click();
  await expect(summary).toHaveAttribute('data-status', 'accepted');
  const obs = page.locator('#debAi .ai-item[data-item="observation-1"]');
  const own = 'My own words for this observation.';
  await expect(obs).toHaveCount(1); // the session has findings, so the draft has an observation
  {
    await obs.locator('[data-act="edit"]').click();
    await obs.locator('textarea').fill(own);
    await obs.locator('[data-act="save"]').click();
    await expect(obs).toHaveAttribute('data-status', 'edited');
    await expect(obs).toContainText('edited by instructor');
    await expect(obs).toContainText(own);
    // evidence: the finding, then the line it rests on, highlighted
    const ev = obs.locator('.ai-ev button');
    const f = await ev.first().textContent();
    await ev.first().click();
    await expect(page.locator(`#debFindings [data-ref="${f}"]`)).toHaveClass(/hl/);
    const rest = (await ev.allTextContents()).find(id => /^[ECI]/.test(id));
    expect(rest).toBeTruthy(); // a finding rests on an event, a clearance or an inject
    {
      await ev.filter({ hasText: new RegExp(`^${rest}$`) }).click();
      const list = rest[0] === 'E' ? '#debTimeline' : rest[0] === 'C' ? '#debClearances' : '#debInjects';
      await expect(page.locator(`${list} [data-ref="${rest}"]`)).toHaveClass(/hl/);
      await expect(page.locator(`${list} [data-ref="${rest}"]`)).toBeInViewport();
    }
  }
  const focus = page.locator('#debAi .ai-item[data-item="next_focus-1"]');
  await focus.locator('[data-act="delete"]').click();
  await expect(focus).toHaveAttribute('data-status', 'deleted');
  expect(await noOverflow(page)).toBe(true);
  await info.attach('review', { body: await page.screenshot(), contentType: 'image/png' });

  // the export holds the review, never the key
  const [dl] = await Promise.all([page.waitForEvent('download'), page.locator('#debExport').click()]);
  const file = info.outputPath('record.json'); await dl.saveAs(file);
  const text = fs.readFileSync(file, 'utf8'), rec = JSON.parse(text);
  expect(text).not.toContain(KEY);
  expect(rec).toMatchObject({ schemaVersion: 6, aiDebrief: { model: 'claude-opus-5-5', ok: true, validator: { ok: true, errors: [] } } });
  expect(rec.aiDebrief.items.find(x => x.id === 'summary').status).toBe('accepted');
  // and the PDF neither
  const [pdf] = await Promise.all([page.waitForEvent('download'), page.locator('#debPdf').click()]);
  const pf = info.outputPath('debrief.pdf'); await pdf.saveAs(pf);
  expect(fs.readFileSync(pf).includes(Buffer.from(KEY))).toBe(false);

  // reopened from History: as it was left
  const statuses = await items.evaluateAll(xs => xs.map(x => [x.dataset.item, x.dataset.status]));
  await page.locator('#debClose').click();
  await page.locator('#tab-history').click();
  await page.locator('#histList .hist-row').first().locator('[data-h="open"]').click();
  await expect(page.locator('#debAi .ai-item').first()).toBeVisible();
  expect(await page.locator('#debAi .ai-item').evaluateAll(xs => xs.map(x => [x.dataset.item, x.dataset.status]))).toEqual(statuses);
  await expect(obs).toContainText(own);
  expect(calls.length).toBe(2); // no new request
  expect(await stored(page)).not.toContain(KEY);
  expect(errors).toEqual([]);
});

test('a draft that fails validation: no draft, only the reasons', async ({ page }) => {
  const calls = await mockApi(page, 'bad');
  await open(page, '/');
  await endSession(page);
  await addKey(page);
  await page.locator('#debAi [data-act="draft"]').click();
  await expect(page.locator('#debAi .ai-why')).toContainText('"F99" is not a finding or an event in this record.');
  await expect(page.locator('#debAi')).toContainText('No draft');
  await expect(page.locator('#debAi .ai-item')).toHaveCount(0);
  await expect(page.locator('#debAi [data-act="draft"]')).toHaveText('Draft again');
  expect(calls.length).toBe(3); // a tool round, the answer, and one retry with the reasons
});

test('an idle session: no call, and why', async ({ page }) => {
  const calls = await mockApi(page);
  await open(page, '/');
  await endSession(page, { input: false });
  await addKey(page);
  await expect(page.locator('#aiIdle')).toContainText('No controller input in this session');
  await expect(page.locator('#debAi [data-act="draft"]')).toHaveCount(0);
  expect(calls).toHaveLength(0);
});

test('an API error says what to do; the key is not shown', async ({ page }) => {
  await page.route('https://api.anthropic.com/**', route => route.fulfill({ status: 401, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify({ type: 'error', error: { type: 'authentication_error', message: 'invalid x-api-key' } }) }));
  await open(page, '/');
  await endSession(page);
  await addKey(page);
  await page.locator('#debAi [data-act="draft"]').click();
  await expect(page.locator('#debAi .ai-why')).toHaveText('The API key was not accepted (401). Check it in AI settings, or paste a new one.');
  expect(await page.content()).not.toContain(KEY);
});

test('instructor window: the draft and the key never go over the trainee link (BroadcastChannel)', async ({ page }) => {
  await page.addInitScript(() => {
    window.__sent = [];
    const post = BroadcastChannel.prototype.postMessage;
    BroadcastChannel.prototype.postMessage = function (m) { window.__sent.push(JSON.stringify(m)); return post.call(this, m); };
  });
  await mockApi(page);
  await open(page, '/?role=instructor');
  await endSession(page);
  await addKey(page);
  await page.locator('#debAi [data-act="draft"]').click();
  await expect(page.locator('#debAi .ai-item').first()).toBeVisible();
  const draft = await page.locator('#debAi .ai-item[data-item="summary"] .ai-text').textContent();
  const sent = await page.evaluate(() => window.__sent.join('\n'));
  expect(sent.length).toBeGreaterThan(0); // the link was in use
  expect(sent).not.toContain(KEY);
  expect(sent).not.toContain(draft);
});

test('trainee window: no AI debrief', async ({ page }) => {
  await open(page, '/?role=trainee');
  await expect(page.locator('#debAi')).toBeHidden();
});
