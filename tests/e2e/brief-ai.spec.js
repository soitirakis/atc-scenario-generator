import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import { open } from './load.js';

// The AI draft of the exercise brief's narrative, in the instructor window, with the Anthropic API mocked
// by route interception: no request leaves the machine. The mock answers like the API: it asks for the
// injects (a tool call), then writes the three sections from what the tool returned and the overview's
// peak, so the narrative passes the same checks as a real one. mode 'bad' invents an emergency.
const KEY = 'e2e-brief-key-4c1d-not-a-real-key';

async function mockApi(page, mode = 'good') {
  const calls = [];
  await page.route('https://api.anthropic.com/**', async route => {
    const body = JSON.parse(route.request().postData() || '{}');
    calls.push({ headers: route.request().headers(), body });
    const results = body.messages.flatMap(m => (Array.isArray(m.content) ? m.content : [])).filter(c => c.type === 'tool_result');
    const msg = (content, stop) => ({ id: `m${calls.length}`, type: 'message', role: 'assistant', model: body.model, content, stop_reason: stop, usage: { input_tokens: 5000, output_tokens: 700, cache_read_input_tokens: 1000, cache_creation_input_tokens: 0 } });
    let out;
    if (!results.length) out = msg([{ type: 'tool_use', id: 'tu1', name: 'list_injects', input: {} }], 'tool_use');
    else {
      const inj = JSON.parse(results[0].content), peak = JSON.parse(body.messages[0].content.replace(/^[^{]*/, '').replace(/\n\nDraft the three sections[\s\S]*$/, '')).peak;
      const draft = (typeof mode === 'function' ? mode() : mode) === 'bad'
        ? { scenario: { text: 'An emergency descent comes at the peak (P1).', evidence: ['P1'] }, instructor_notes: { text: 'Watch the peak (P1).', evidence: ['P1'] }, expected_actions: { text: 'Act at the peak (P1).', evidence: ['P1'] } }
        : {
          scenario: { text: `Traffic builds to the peak at ${peak.time} (P1). ${inj.map(i => `${i.inject} at ${i.time} (${i.id}).`).join(' ')}`, evidence: ['P1', ...inj.map(i => i.id)] },
          instructor_notes: { text: `${inj.map(i => `Watch ${i.aircraft} at ${i.time} (${i.id}).`).join(' ')} The busiest minute is ${peak.time} (P1).`, evidence: [...inj.map(i => i.id), 'P1'] },
          expected_actions: { text: inj.map(i => `At ${i.time} (${i.id}): ${i.expected_action}`).join(' ').slice(0, 880).replace(/\s\S*$/, '.'), evidence: inj.map(i => i.id) }
        };
      out = msg([{ type: 'text', text: JSON.stringify(draft) }], 'end_turn');
    }
    await route.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify(out) });
  });
  return calls;
}
/** The instructor window with a library scenario, its brief checked. */
async function checked(page, lib = 'ro-arges-foundational') {
  await open(page, '/?role=instructor');
  await page.locator('#tab-scenario').click();
  await page.locator('#libSel').selectOption(lib);
  await page.locator('#libLoad').click();
  await page.locator('#tab-instr').click();
  await page.locator('#exBuild').click();
  await expect(page.locator('#exBrief')).toBeVisible();
}
async function addKey(page) {
  await page.locator('#exAi [data-act="key"]').click();
  await page.locator('#aiKeyInput').fill(KEY);
  await page.locator('#aiKeySave').click();
  await expect(page.locator('#aiKeyDlg')).toBeHidden();
}
const item = (page, id) => page.locator(`#exAi .ai-item[data-item="${id}"]`);
const noOverflow = page => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);

test('Draft narrative: from the computed brief; review each section; ids jump; saved with the scenario file, never the key', async ({ page }, info) => {
  const calls = await mockApi(page), errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await checked(page);
  await expect(page.locator('#exAi')).toContainText('Add your Anthropic API key to draft one');
  await expect(page.locator('#exAi [data-act="draft"]')).toHaveCount(0);
  await addKey(page);
  await expect(page.locator('#baiNotice')).toHaveText('Sends the computed brief (traffic, conflicts, injects, objectives, warnings) to Anthropic (Claude Opus 5.5). No names.');
  await page.locator('#exAi [data-act="draft"]').click();
  await expect(item(page, 'scenario')).toBeVisible();
  // what went: the brief's prompt and tools, the key in its header only
  expect(calls[0].body.system).toMatch(/^You draft the narrative of an exercise brief/);
  expect(calls[0].body.tools.map(t => t.name)).toContain('list_injects');
  expect(calls[0].headers['x-api-key']).toBe(KEY);
  expect(JSON.stringify(calls.map(c => c.body))).not.toContain(KEY);

  await expect(page.locator('#baiCounts')).toContainText('3 items: 0 accepted, 0 edited, 0 deleted, 3 pending · 0 edits on 0 items');
  await expect(page.locator('#exAi .ai-item .ai-h b')).toHaveText(['Scenario description', 'Instructor notes', 'Expected trainee actions']);
  // an id in the text jumps to the brief's line
  await item(page, 'scenario').locator('.ai-text .ai-id', { hasText: /^I1$/ }).click();
  await expect(page.locator('#exBrief [data-ref="I1"]')).toHaveClass(/hl/);
  await item(page, 'scenario').locator('.ai-ev button', { hasText: /^P1$/ }).click();
  await expect(page.locator('#exBrief [data-ref="P1"]')).toHaveClass(/hl/);

  await item(page, 'scenario').locator('[data-act="accept"]').click();
  const notes = item(page, 'instructor_notes');
  for (const t of ['Watch both level requests and the bust.', 'Watch both level requests, the bust and the peak.']) {
    await notes.locator('[data-act="edit"]').click(); await notes.locator('textarea').fill(t); await notes.locator('[data-act="save"]').click();
  }
  await expect(notes.locator('[data-edits]')).toHaveText('edited 2×');
  await notes.locator('[data-act="history"]').click();
  await expect(notes.locator('.ai-steps li')).toHaveCount(2);
  await item(page, 'expected_actions').locator('[data-act="delete"]').click();
  await expect(page.locator('#baiCounts')).toContainText('3 items: 1 accepted, 1 edited, 1 deleted, 0 pending · 2 edits on 1 item');
  await expect(page.locator('#baiCounts')).toContainText('Review finished');
  await expect(page.locator('#exState')).toHaveText(/^checked/); // a decision does not change the scenario
  expect(await noOverflow(page)).toBe(true);

  // the brief PDF downloads (its text is checked in the unit tests), without the key
  const [pdf] = await Promise.all([page.waitForEvent('download'), page.locator('#exPdf').click()]);
  const pf = info.outputPath('brief.pdf'); await pdf.saveAs(pf);
  expect(fs.readFileSync(pf).includes(Buffer.from(KEY))).toBe(false);
  // the scenario file keeps the narrative and every decision, never the key
  await page.locator('#tab-scenario').click();
  const [dl] = await Promise.all([page.waitForEvent('download'), page.locator('#scnExport').click()]);
  const file = info.outputPath('scenario.json'); await dl.saveAs(file);
  const text = fs.readFileSync(file, 'utf8'), json = JSON.parse(text);
  expect(text).not.toContain(KEY);
  expect(json).toMatchObject({ schemaVersion: 2, aiBrief: { model: 'claude-opus-5-5', ok: true } });
  expect(json.aiBrief.items.map(x => x.status)).toEqual(['accepted', 'edited', 'deleted']);
  expect(json.aiBrief.items[1].history.map(h => h.text)).toEqual(['Watch both level requests and the bust.', 'Watch both level requests, the bust and the peak.']);

  // imported again, and the brief checked: the review as it was left
  await page.reload();
  await page.locator('#tab-scenario').click();
  await page.locator('#scnFile').setInputFiles(file);
  await page.locator('#tab-instr').click();
  await page.locator('#exBuild').click();
  await expect(page.locator('#baiCounts')).toContainText('3 items: 1 accepted, 1 edited, 1 deleted, 0 pending · 2 edits on 1 item');
  await expect(notes).toContainText('Watch both level requests, the bust and the peak.');
  expect(calls.length).toBe(2);
  expect(errors).toEqual([]);
});

test('a narrative that invents an event: no draft, only the reasons; Draft again keeps the earlier draft', async ({ page }) => {
  let mode = 'good';
  await mockApi(page, () => mode);
  await checked(page);
  await addKey(page);
  await page.locator('#exAi [data-act="draft"]').click();
  await item(page, 'scenario').locator('[data-act="accept"]').click();
  mode = 'bad';
  await page.locator('#exAi [data-act="redraft"]').click();
  await expect(page.locator('#baiConfirm')).toContainText('stay in the scenario file, under Earlier drafts');
  await page.locator('#baiConfirm [data-act="draft"]').click();
  await expect(page.locator('#baiNotice2')).toContainText('The new draft did not pass the checks; this draft is unchanged.');
  await expect(page.locator('#baiNotice2 .ai-why')).toContainText('names an inject this brief does not have');
  await expect(page.locator('#baiCounts')).toContainText('1 accepted');
  mode = 'good';
  await page.locator('#exAi [data-act="redraft"]').click();
  await page.locator('#baiConfirm [data-act="draft"]').click();
  await expect(page.locator('#baiCounts')).toContainText('3 pending');
  await page.locator('#baiPrev summary').click();
  await expect(page.locator('#baiPrev summary')).toHaveText('Earlier drafts of this narrative (2), kept with their decisions');
});

test('the scenario changes after the draft: the narrative is marked stale until it is drafted again', async ({ page }) => {
  await mockApi(page);
  await checked(page);
  await addKey(page);
  await page.locator('#exAi [data-act="draft"]').click();
  await item(page, 'scenario').locator('[data-act="accept"]').click();
  // the scenario changes (here its seed) after the narrative was drafted
  await page.evaluate(() => { window.__sim.scenario.seed += 1; });
  await expect(page.locator('#exState')).toHaveText('scenario changed: check it again');
  await page.locator('#exBuild').click();
  await expect(page.locator('#baiBanner')).toHaveText('The scenario has changed since this narrative was drafted: draft it again. The brief PDF leaves it out until then.');
});

test('trainee window: no AI narrative', async ({ page }) => {
  await open(page, '/?role=trainee');
  await expect(page.locator('#exAi')).toBeHidden();
});
