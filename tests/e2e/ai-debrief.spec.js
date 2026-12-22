import { test, expect } from '@playwright/test';
import { open } from './load.js';
import fs from 'node:fs';

// The AI debrief in the app, with the Anthropic API mocked by route interception: no request leaves the
// machine. The mock answers like the API: first a tool call (list_findings), then a debrief built from
// the findings the tool returned, so it passes validateDebrief for whatever session the test plays.
const KEY = 'e2e-test-key-7f3a9c21-not-a-real-key';
const API = 'https://api.anthropic.com/v1/messages';

/** Route the API. mode 'good' drafts a valid debrief, 'bad' one citing a finding that does not exist (rejected twice); a function gives the mode per request. */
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
      const debrief = (typeof mode === 'function' ? mode() : mode) === 'bad'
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
  await expect(page.locator('#aiCounts')).toContainText(`${n} items: 0 accepted, 0 edited, 0 deleted, ${n} pending · 0 edits on 0 items`);
  await expect(page.locator('#aiCounts')).toContainText(`Review not finished: ${n} items still need a decision.`);
  await expect(page.locator('#aiBanner')).toHaveCount(0); // a record saved now: graded by the current engine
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
  expect(rec).toMatchObject({ schemaVersion: 7, aiDebrief: { model: 'claude-opus-5-5', ok: true, validator: { ok: true, errors: [] } } });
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

test('the counter, edit history over several edits and an undo, kept after reopening from History; ids in the text jump', async ({ page }) => {
  await mockApi(page);
  await open(page, '/');
  await endSession(page);
  await addKey(page);
  await page.locator('#debAi [data-act="draft"]').click();
  const obs = page.locator('#debAi .ai-item[data-item="observation-1"]');
  await expect(obs).toBeVisible();
  await expect(page.locator('#aiCounts')).toContainText('3 items: 0 accepted, 0 edited, 0 deleted, 3 pending · 0 edits on 0 items');
  // the ids written in the text are buttons, and jump like the evidence buttons
  const inText = obs.locator('.ai-text .ai-id');
  const ids = await inText.allTextContents();
  expect(ids.length).toBeGreaterThanOrEqual(2);
  await inText.first().click();
  await expect(page.locator(`#debFindings [data-ref="${ids[0]}"]`)).toHaveClass(/hl/);
  const other = ids.find(id => /^[ECI]/.test(id));
  await inText.filter({ hasText: new RegExp(`^${other}$`) }).click();
  await expect(page.locator(`.deb-main [data-ref="${other}"]`)).toHaveClass(/hl/);
  const original = await obs.locator('.ai-text').textContent();

  const save = async text => { await obs.locator('[data-act="edit"]').click(); await obs.locator('textarea').fill(text); await obs.locator('[data-act="save"]').click(); };
  await save('Version one.');
  await expect(obs.locator('[data-edits]')).toHaveText('edited 1×');
  await save('Version two.');
  await expect(obs.locator('[data-edits]')).toHaveText('edited 2×');
  await obs.locator('[data-act="undo"]').click();
  await expect(obs).toHaveAttribute('data-status', 'pending');
  await expect(obs.locator('.ai-text')).toHaveText(original);
  await expect(obs.locator('[data-edits]')).toHaveText('edited 2×, undone'); // the edits were made, and undone: the AI's text again
  await save('Version three, about the late assume.');
  await expect(obs.locator('[data-edits]')).toHaveText('edited 3×');
  await page.locator('#debAi .ai-item[data-item="summary"] [data-act="accept"]').click();
  await expect(page.locator('#aiCounts')).toContainText('Review not finished: 1 item still needs a decision.');
  await page.locator('#debAi .ai-item[data-item="next_focus-1"] [data-act="delete"]').click();
  await expect(page.locator('#aiCounts')).toContainText('3 items: 1 accepted, 1 edited, 1 deleted, 0 pending · 3 edits on 1 item');
  await expect(page.locator('#aiCounts')).toContainText('Review finished: every item has a decision.');

  const history = async () => {
    await obs.locator('[data-act="history"]').click();
    await expect(obs.locator('[data-act="history"]')).toHaveAttribute('aria-expanded', 'true');
    await expect(obs.locator('.ai-hist')).toContainText(original);
    await expect(obs.locator('.ai-diff ins')).toContainText('Version three, about the late assume.');
    expect((await obs.locator('.ai-steps li').allTextContents()).map(t => t.replace(/^\S+ \S+ /, ''))).toEqual([
      'edited: Version one.', 'edited: Version two.', 'undone (back to the AI\'s text, pending)', 'edited: Version three, about the late assume.']);
  };
  await history();
  // reopened from History: the decisions, the counter and the edit history as they were left
  await page.locator('#debClose').click();
  await page.locator('#tab-history').click();
  await page.locator('#histList .hist-row').first().locator('[data-h="open"]').click();
  await expect(page.locator('#aiCounts')).toContainText('3 items: 1 accepted, 1 edited, 1 deleted, 0 pending · 3 edits on 1 item');
  await expect(obs.locator('[data-edits]')).toHaveText('edited 3×');
  await history();
  expect(await noOverflow(page)).toBe(true);
});

test('a record saved by an older version: the re-grading banner once, above the draft; the model is told not to repeat it', async ({ page }) => {
  const calls = await mockApi(page);
  await open(page, '/');
  await page.locator('#tab-history').click();
  await page.locator('#histFile').setInputFiles(new URL('../eval/golden/los.json', import.meta.url).pathname);
  await page.locator('#histList .hist-row').first().locator('[data-h="open"]').click();
  await expect(page.locator('#debrief')).toBeVisible();
  await addKey(page);
  await page.locator('#debAi [data-act="draft"]').click();
  await expect(page.locator('#aiBanner')).toContainText('Saved by an older version: findings re-graded with current rules.');
  await expect(page.locator('#aiBanner')).toHaveCount(1);
  await page.locator('#aiBanner summary').click();
  await expect(page.locator('#aiBanner li')).toHaveText(['CB cell and deviations · AFR1628: graded by an older version of the rules, and the record does not hold what is needed to grade it again. Since then: a request now counts as answered by a reply or by a clearance on what was asked (any level clearance for a level request), timed to that transmission; a deviation less than 30 s after its request no longer counts against the trainee; for a CB cell, deviation requests from any of the trainee\'s aircraft near the cell now count, not only the flight the inject names. Check this inject yourself.']);
  await expect(page.locator('#aiBanner')).not.toContainText('#');
  await expect(page.locator('#debAi .ai-item')).not.toContainText(['older']);
  expect(calls[0].body.system).toContain('do not mention re-grading, older engines or record versions in the summary, observations, strengths or focus items');
});

test('a draft made before the edit history: its edit counted, and "edit history not recorded" instead of 0', async ({ page }, info) => {
  await mockApi(page);
  // los.json as the app stored it after a draft reviewed before the edit history existed
  const los = JSON.parse(fs.readFileSync(new URL('../eval/golden/los.json', import.meta.url), 'utf8'));
  const item = (id, kind, text, status, more = {}) => ({ id, kind, text, original: text, evidence: [], status, ...more });
  const rec = { ...los, schemaVersion: 6, savedVersion: 4, startControl: 'not logged', aiDebrief: {
    model: 'claude-opus-5-5', date: '2026-12-21T18:27:00.000Z', ok: true, requests: 3, answers: 1, retry: false, usage: { input: 1, cacheWrite: 0, cacheRead: 0, output: 1 }, cost: 0.09, validator: { ok: true, errors: [] }, reviewedAt: '2026-12-21T18:30:00.000Z',
    items: [item('summary', 'summary', 'Separation was lost once.', 'accepted'),
      { ...item('observation-1', 'observation', 'The first clearance came after the alert ended (F1, S1).', 'edited', { competency: 'Separation & Conflict Resolution', evidence: ['F1', 'S1'] }), text: 'My own words (F1).', editedAt: '2026-12-21T18:29:00.000Z' },
      item('next_focus-1', 'next_focus', 'Act on the first alert.', 'deleted', { competency: 'Separation & Conflict Resolution' })] } };
  const file = info.outputPath('los-old-draft.json'); fs.writeFileSync(file, JSON.stringify(rec));
  await open(page, '/');
  await page.locator('#tab-history').click();
  await page.locator('#histFile').setInputFiles(file);
  await page.locator('#histList .hist-row').first().locator('[data-h="open"]').click();
  await expect(page.locator('#aiCounts')).toContainText('3 items: 1 accepted, 1 edited, 1 deleted, 0 pending · edit history not recorded for this draft (1 edit counted, one per edited item)');
  const obs = page.locator('#debAi .ai-item[data-item="observation-1"]');
  await expect(obs.locator('[data-edits]')).toHaveText('edited 1×');
  await obs.locator('[data-act="history"]').click();
  await expect(obs.locator('.ai-hist')).toContainText('Edit history not recorded for this draft');
  await expect(obs.locator('.ai-steps li')).toHaveCount(1);
});

test('Draft again: asked first; the old draft and its decisions kept under Earlier drafts; a failed new draft leaves the current one', async ({ page }) => {
  let mode = 'good';
  const calls = await mockApi(page, () => mode);
  await open(page, '/');
  await endSession(page);
  await addKey(page);
  await page.locator('#debAi [data-act="draft"]').click();
  await page.locator('#debAi .ai-item[data-item="summary"] [data-act="accept"]').click();
  await page.locator('#debAi .ai-item[data-item="next_focus-1"] [data-act="delete"]').click();
  await page.locator('#debAi [data-act="redraft"]').click();
  await expect(page.locator('#aiConfirm')).toContainText('This draft and every decision on it stay in the record, under Earlier drafts; nothing is deleted.');
  await page.locator('#aiConfirm [data-act="noredraft"]').click();
  await expect(page.locator('#aiConfirm')).toHaveCount(0);
  expect(calls).toHaveLength(2);
  await page.locator('#debAi [data-act="redraft"]').click();
  await page.locator('#aiConfirm [data-act="draft"]').click();
  await expect(page.locator('#aiCounts')).toContainText('3 items: 0 accepted, 0 edited, 0 deleted, 3 pending');
  await page.locator('#aiPrev summary').click();
  await expect(page.locator('#aiPrev summary')).toHaveText('Earlier drafts of this session (1), kept with their decisions');
  await expect(page.locator('#aiPrev')).toContainText('3 items: 1 accepted, 0 edited, 1 deleted, 1 pending');
  // a new attempt that fails: this draft stays, the attempt is kept with its reasons
  await page.locator('#debAi .ai-item[data-item="summary"] [data-act="accept"]').click();
  mode = 'bad';
  await page.locator('#debAi [data-act="redraft"]').click();
  await page.locator('#aiConfirm [data-act="draft"]').click();
  await expect(page.locator('#aiNotice2')).toContainText('The new draft did not pass the checks; this draft is unchanged.');
  await expect(page.locator('#aiNotice2 .ai-why')).toContainText('"F99" is not a finding or an event in this record.');
  await expect(page.locator('#aiCounts')).toContainText('3 items: 1 accepted, 0 edited, 0 deleted, 2 pending');
  await page.locator('#aiPrev summary').click();
  await expect(page.locator('#aiPrev summary')).toHaveText('Earlier drafts of this session (2), kept with their decisions');
  // kept in the record: reopened from History
  await page.locator('#debClose').click();
  await page.locator('#tab-history').click();
  await page.locator('#histList .hist-row').first().locator('[data-h="open"]').click();
  await expect(page.locator('#aiCounts')).toContainText('3 items: 1 accepted, 0 edited, 0 deleted, 2 pending');
  await expect(page.locator('#aiPrev summary')).toHaveText('Earlier drafts of this session (2), kept with their decisions');
  await page.locator('#aiPrev summary').click();
  await expect(page.locator('#aiPrev')).toContainText('no draft: ');
  expect(await noOverflow(page)).toBe(true);
});

/** los.json with radar snapshots: an STCA one 4 s after its alert (with aircraft marks), and the inject at 03:00. */
function losWithSnaps(info, { stca = true } = {}) {
  const los = JSON.parse(fs.readFileSync(new URL('../eval/golden/los.json', import.meta.url), 'utf8'));
  const img = JSON.parse(fs.readFileSync(new URL('../fixtures/session-record.json', import.meta.url), 'utf8')).snapshots[0].image;
  const snaps = [
    ...(stca ? [{ t: 5, kind: 'stca', label: 'STCA ROT344 / UAE1839', image: img, w: 240, h: 186, marks: [{ cs: 'ROT344', x: 60, y: 50 }, { cs: 'UAE1839', x: 90, y: 70 }, { cs: 'WZZ1', x: 200, y: 160 }] }] : []),
    { t: 180, kind: 'inject', label: 'CB cell and deviations · AFR1628 fired', image: img, w: 240, h: 186 }];
  const file = info.outputPath(`los-snaps-${stca}.json`); fs.writeFileSync(file, JSON.stringify({ ...los, snapshots: snaps }));
  return file;
}
async function draftOn(page, file) {
  await page.locator('#tab-history').click();
  await page.locator('#histFile').setInputFiles(file);
  await page.locator('#histList .hist-row').first().locator('[data-h="open"]').click();
  await addKey(page);
  await page.locator('#debAi [data-act="draft"]').click();
  await expect(page.locator('#debAi .ai-item').first()).toBeVisible();
}

test('evidence snapshots: the picture of that moment, enlarged with the aircraft ringed', async ({ page }, info) => {
  await mockApi(page);
  await open(page, '/');
  await draftOn(page, losWithSnaps(info));
  await page.locator('#debAi .ai-item[data-item="observation-1"] .ai-ev button', { hasText: /^S1$/ }).click();
  await expect(page.locator('#aiSnapCap')).toHaveText('Radar at 00:05 · STCA ROT344 / UAE1839 (S1 at 00:01). Click to enlarge.');
  await page.locator('#aiSnap .snap-open').click();
  await expect(page.locator('#snapDlg')).toBeVisible();
  await expect(page.locator('#snapTitle')).toHaveText('Radar at 00:05 · STCA ROT344 / UAE1839');
  await expect(page.locator('#snapWrap .snap-mark')).toHaveCount(2); // the pair, not the other aircraft
  expect(await page.locator('#snapWrap .snap-mark').evaluateAll(xs => xs.map(x => [x.dataset.cs, x.style.left, x.style.top]))).toEqual([['ROT344', '25%', '26.88%'], ['UAE1839', '37.5%', '37.63%']]);
  await expect(page.locator('#snapNote')).toHaveText('Ringed: ROT344, UAE1839 (S1).');
  const wide = await page.locator('#snapWrap img').evaluate(i => i.getBoundingClientRect().width);
  expect(wide).toBeGreaterThan(240); // enlarged
  await page.locator('#snapClose').click();
  await expect(page.locator('#snapDlg')).toBeHidden();
  expect(await noOverflow(page)).toBe(true);
});

test('evidence snapshots: one 3 minutes away is not shown as that moment: said so, small, behind a click', async ({ page }, info) => {
  await mockApi(page);
  await open(page, '/');
  await draftOn(page, losWithSnaps(info, { stca: false }));
  await page.locator('#debAi .ai-item[data-item="observation-1"] .ai-ev button', { hasText: /^S1$/ }).click();
  await expect(page.locator('#aiSnapCap')).toHaveText('No radar picture at 00:01; nearest is 03:00 (CB cell and deviations · AFR1628 fired).');
  await expect(page.locator('#aiSnap .snap-open img')).toBeHidden(); // folded
  await page.locator('#aiSnap .snap-far summary').click();
  await expect(page.locator('#aiSnap .snap-open.small img')).toBeVisible();
  expect(await page.locator('#aiSnap .snap-open.small img').evaluate(i => i.getBoundingClientRect().height)).toBeLessThanOrEqual(110);
  await page.locator('#aiSnap .snap-open').click();
  await expect(page.locator('#snapNote')).toHaveText('This picture was saved before aircraft positions were kept with it, so ROT344, UAE1839 cannot be marked.');
});

test('a session played live takes a radar picture when each STCA alert starts: at most 8, size in check, aircraft positions kept', async ({ page }, info) => {
  await open(page, '/');
  // ARGES, advanced, seed 4127 (as busy2.json): STCA alerts on the trainee's traffic
  await page.locator('#tab-scenario').click();
  await page.locator('#seed').fill('4127');
  await page.locator('#difficulty').selectOption('advanced');
  await page.locator('#traineeName').fill('Ana Pop');
  await page.locator('#pausedStart').click();
  await page.evaluate(() => { const s = window.__sim, a = s.ac.find(x => x.ctl === 'ass'); s.clearLevel(a.id, a.cfl - 20); window.__stepCapture(100000); });
  await expect(page.locator('#debrief')).toBeVisible();
  const [dl] = await Promise.all([page.waitForEvent('download'), page.locator('#debExport').click()]);
  const file = info.outputPath('live.json'); await dl.saveAs(file);
  const rec = JSON.parse(fs.readFileSync(file, 'utf8')), stca = rec.snapshots.filter(s => s.kind === 'stca');
  const ours = rec.alerts.filter(a => a.ours);
  expect(ours.length).toBeGreaterThan(0);
  expect(stca.length).toBeGreaterThan(0);
  expect(stca.length).toBeLessThanOrEqual(8);
  for (const s of stca) {
    expect(s.label).toMatch(/^STCA \S+ \/ \S+$/);
    const pair = s.label.slice(5).split(' / '), a = ours.find(x => x.a === pair[0] && x.b === pair[1]);
    expect(a, s.label).toBeTruthy();
    expect(s.t).toBe(a.clearableAt); // taken when the alert became the trainee's: its start, as a rule
  }
  for (const s of rec.snapshots) {
    expect(s.image.length).toBeLessThan(250000); // a JPEG of at most 800 px: about 180 KB at most
    expect(s.w).toBeLessThanOrEqual(800);
    expect(s.marks.length).toBeGreaterThan(0);
    for (const m of s.marks) expect(m.x >= 0 && m.y >= 0 && m.x <= s.w && m.y <= s.h).toBe(true);
  }
  expect(rec.snapshots.length).toBeLessThanOrEqual(24);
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

test('two windows: the trainee sees nothing of the draft until the review is finished, then the approved text only, labelled; never the key', async ({ page, context }) => {
  await mockApi(page);
  await open(page, '/?role=instructor');
  const trainee = await context.newPage();
  await open(trainee, '/?role=trainee');
  await expect(trainee.locator('#roleTag')).toHaveText('TRAINEE · linked');
  await page.locator('#traineeName').fill('Ana Pop');
  await page.locator('#pausedStart').click();
  await page.evaluate(() => { const s = window.__sim, a = s.ac.find(x => x.ctl === 'ass'); s.clearLevel(a.id, a.cfl - 20); while (!s.ended) s.step(); });
  await expect(page.locator('#debrief')).toBeVisible();
  await expect(trainee.locator('#debrief')).toBeVisible();
  await addKey(page, { remember: true }); // even remembered on this computer: the trainee window never reads it
  await page.locator('#debAi [data-act="draft"]').click();
  await expect(page.locator('#debAi .ai-item').first()).toBeVisible();
  const draft = await page.locator('#debAi .ai-item[data-item="summary"] .ai-text').textContent();
  await page.locator('#debAi .ai-item[data-item="summary"] [data-act="accept"]').click();
  const obs = page.locator('#debAi .ai-item[data-item="observation-1"]');
  await obs.locator('[data-act="edit"]').click();
  await obs.locator('textarea').fill('Approved in the instructor\'s words.');
  await obs.locator('[data-act="save"]').click();
  // one item still pending: nothing in the trainee window
  await page.waitForTimeout(1500); // two publishes
  await expect(trainee.locator('#debAiOk')).toBeHidden();
  expect(await trainee.content()).not.toContain(draft);
  await page.locator('#debAi .ai-item[data-item="next_focus-1"] [data-act="delete"]').click();
  // finished: the approved text, labelled; the deleted item not
  await expect(trainee.locator('#debAiOk')).toBeVisible({ timeout: 5000 });
  await expect(trainee.locator('#debAiOk h4')).toHaveText('AI-drafted, approved by instructor');
  await expect(trainee.locator('#debAiOk .ai-item')).toHaveCount(2);
  await expect(trainee.locator('#debAiOk')).toContainText(draft);
  await expect(trainee.locator('#debAiOk')).toContainText('Approved in the instructor\'s words.');
  await expect(trainee.locator('#debAiOk .ai-item[data-status="edited"]')).toContainText('edited by instructor');
  await expect(trainee.locator('#debAiOk')).not.toContainText('Keep the scan going');
  await expect(trainee.locator('#debAi')).toBeHidden();
  expect(await trainee.content()).not.toContain(KEY);
  expect(await trainee.evaluate(() => [...document.querySelectorAll('input')].some(i => i.value.includes('e2e-test-key')))).toBe(false);
});

test('trainee window: no AI debrief', async ({ page }) => {
  await open(page, '/?role=trainee');
  await expect(page.locator('#debAi')).toBeHidden();
});
