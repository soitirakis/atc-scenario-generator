#!/usr/bin/env node
// Regenerate the screenshots in docs/USER-GUIDE.md (docs/img/guide-*.png).
// Builds the app, serves dist/ with `vite preview`, and drives it with Playwright (Chromium).
//
//   npm run guide:shots
//
// Reproducible: every session is built with SEED in ARGES, the page clock is fixed to WHEN (dates in
// the debrief and history), the browser runs in UTC with en-GB formats, and the history and progress
// views use the test fixture records.
// While the clock runs, a scripted trainee works the traffic, as in scripts/screenshots.mjs.
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = path.join(root, 'docs', 'img');
const PORT = 4181, URL = `http://localhost:${PORT}/`;
const VIEW = { width: 1280, height: 800 };
const SEED = 4127, WHEN = new Date('2026-11-14T09:00:00Z');
// times and number formats as in UTC and en-GB, whatever the machine's settings
const CTX = { viewport: VIEW, deviceScaleFactor: 1, timezoneId: 'UTC', locale: 'en-GB' };
const FIXTURE = path.join(root, 'tests', 'fixtures', 'progress-records.json');
const written = [];

function build() {
  const r = spawnSync('npx', ['vite', 'build'], { cwd: root, stdio: 'inherit' });
  if (r.status !== 0) throw new Error('build failed');
}

async function serve() {
  const srv = spawn('npx', ['vite', 'preview', '--port', String(PORT), '--strictPort'], { cwd: root, stdio: 'ignore' });
  for (let i = 0; i < 60; i++) {
    try { if ((await fetch(URL)).ok) return srv; } catch { /* not up yet */ }
    await new Promise(r => setTimeout(r, 250));
  }
  srv.kill();
  throw new Error(`preview server did not start on ${URL}`);
}

/**
 * Advance the paused session by `seconds`, working the traffic like a trainee would. capture: step as
 * the run loop does, with its radar snapshots (window.__stepCapture), for the AI debrief's evidence.
 */
const work = (page, seconds, capture = false) => page.evaluate(([seconds, capture]) => {
  const s = window.__sim;
  for (let i = 0; i < seconds && !s.ended; i++) {
    for (const a of s.ac) {
      if (a.ctl === 'pend' || a.noXfer) s.assume(a.id);
      if (a.req && i % 7 === 0) s.answer(a.id, true);
      if (a.ctl !== 'ass' || a.tExit === null) continue;
      if (a.xfl !== null && Math.round(a.cfl) !== a.xfl && a.tExit <= 400 && !s.freqBusy()) s.clearLevel(a.id, a.xfl);
      if (a.tExit <= 45) s.transfer(a.id);
    }
    if (capture) window.__stepCapture(1); else s.step();
  }
}, [seconds, capture]);

const settle = page => page.waitForTimeout(1500); // the side panel refreshes twice a second; let it do so a few times

async function shot(page, name) {
  await settle(page);
  const f = `guide-${name}.png`;
  await page.screenshot({ path: path.join(out, f) });
  written.push(f);
}

/** A page at the fixed time, with the fonts loaded, in Instructor mode unless asked for Practice. */
async function open(context, url = URL, mode = 'instructor') {
  const page = await context.newPage();
  await page.addInitScript(m => localStorage.setItem('atc.mode', m), mode);
  await page.clock.setFixedTime(WHEN);
  await page.goto(url);
  await page.evaluate(() => document.fonts.ready);
  return page;
}
async function seeded(page, difficulty = 'advanced') {
  await page.locator('#difficulty').selectOption(difficulty);
  await page.locator('#tab-scenario').click();
  await page.locator('#seed').fill(String(SEED));
  await page.locator('#buildLocal').click();
  await page.locator('#tab-live').click();
}
/** Start, then freeze so the script drives the clock: both clicks in one task, so no frame runs the clock in between. */
const startFrozen = page => page.evaluate(() => { document.getElementById('pausedStart').click(); document.getElementById('playBtn').click(); });
/** Work the traffic for 2 minutes, then on until STCA predicts a conflict that is not yet a loss of separation (the script does not solve conflicts). */
async function toConflict(page) {
  await work(page, 120);
  for (let i = 0; i < 60; i++) {
    const ok = await page.evaluate(() => { const c = window.__sim.stca; return c.some(x => x.level === 'pred') && !c.some(x => x.level === 'los'); });
    if (ok) break;
    await work(page, 5);
  }
}
const selectBusy = page => page.evaluate(() => {
  const s = window.__sim, mine = s.ac.filter(a => a.ctl === 'ass' && a.lastIn);
  const pick = mine.find(a => a.xfl !== null && Math.round(a.cfl) !== a.xfl) || mine[0];
  if (pick) window.__radar.sel = pick.id;
  return pick && pick.id;
});
async function importFixture(page) {
  const records = JSON.parse(fs.readFileSync(FIXTURE, 'utf8'));
  await page.locator('#tab-history').click();
  await page.locator('#histFile').setInputFiles({ name: 'records.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({ schemaVersion: 2, kind: 'atc-session-records', records })) });
}

/** The ? beside Traffic: the traffic levels panel, every level counted. */
async function trafficLevels(browser) {
  const context = await browser.newContext(CTX);
  const page = await open(context);
  await page.locator('#diffHelp').click();
  await page.waitForFunction(() => !document.getElementById('diffBody').textContent.includes('counting'));
  await shot(page, 'levels');
  await context.close();
}

async function solo(browser) {
  const context = await browser.newContext(CTX);
  const page = await open(context);
  await seeded(page);
  await page.locator('#traineeName').fill('Ana Pop');
  await page.locator('#instructorName').fill('I. Ionescu');
  await shot(page, 'start');

  await startFrozen(page);
  await toConflict(page);
  await selectBusy(page);
  await shot(page, 'radar');

  // command line: a clearance in shorthand, the readback, the busy frequency
  const cs = await page.evaluate(() => { const s = window.__sim; while (s.freqBusy()) s.step(); const a = s.ac.find(x => x.ctl === 'ass' && x.lastIn && !x.rcf); return a.cs; });
  await page.locator('#cmdLine').fill(`${cs} H090`);
  await page.locator('#cmdLine').press('Enter');
  await page.evaluate(() => { const s = window.__sim, tx = s.tx[s.tx.length - 1]; while (s.t < tx.t) s.step(); });
  await page.locator('#cmdLine').fill(`${cs} 370 S250`); // the next one, typed while the frequency is busy
  await shot(page, 'command');
  await page.locator('#cmdLine').fill('');

  // tools: an RBL and a SEP between the two assumed tracks that come closest, then a level probe
  const box = await page.locator('#scope').boundingBox();
  const pts = await page.evaluate(() => {
    const s = window.__sim, R = window.__radar, mine = s.ac.filter(a => a.ctl === 'ass' && a.lastIn);
    let best = null;
    for (const a of mine) for (const b of mine) {
      if (a.id >= b.id) continue;
      const va = s.groundVel(a), vb = s.groundVel(b), dx = b.x - a.x, dy = b.y - a.y, vx = (vb[0] - va[0]) / 3600, vy = (vb[1] - va[1]) / 3600;
      const t = Math.max(0, -(dx * vx + dy * vy) / (vx * vx + vy * vy || 1)), d = Math.hypot(dx + vx * t, dy + vy * t);
      if (Math.hypot(dx, dy) > 25 && (!best || d < best.d)) best = { d, pair: [a, b] };
    }
    return best.pair.map(m => ({ id: m.id, x: R.sx([m.x, m.y]), y: R.sy([m.x, m.y]) }));
  });
  const click = p => page.mouse.click(box.x + p.x, box.y + p.y);
  await page.locator('#toolRbl').click(); await click(pts[0]); await click(pts[1]);
  await page.locator('#toolSep').click(); await click(pts[0]); await click(pts[1]);
  await click(pts[0]);
  await page.locator('#bProbe').click();
  await page.locator('#probeOut').waitFor();
  await page.waitForTimeout(2000); // the tool's toast goes after 2.6 s
  await shot(page, 'tools');

  await page.locator('#tab-scenario').click();
  await shot(page, 'scenario');
  await page.locator('#tab-data').click();
  await shot(page, 'data');

  // run to the end: the record is saved and the debrief shown
  await page.locator('#toolClear').click();
  await page.locator('#tab-live').click();
  await work(page, 3600);
  await page.locator('#debrief').waitFor();
  await shot(page, 'debrief');

  // the replay at the first STCA alert, with the trainee's view rectangle
  await page.locator('#rpOpen').waitFor();
  await page.locator('#rpOpen').click();
  const stca = await page.locator('#rpMarks .rp-mark.stca').first().getAttribute('data-rp').catch(() => '120');
  await page.locator('#rpSlider').fill(String(Number(stca) + 30));
  await page.evaluate(() => document.getElementById('rpBox').scrollIntoView({ block: 'start' }));
  await shot(page, 'replay');
  await context.close();
}

async function history(browser) {
  const context = await browser.newContext(CTX);
  const page = await open(context);
  await importFixture(page);
  await page.locator('#histMsg').getByText('Imported').waitFor();
  await shot(page, 'history');
  await page.locator('#histSeg [data-v="progress"]').click();
  await shot(page, 'progress');
  await page.locator('#progSuggest').click();
  await page.locator('#suggestBox').waitFor();
  await page.locator('#suggestBox').scrollIntoViewIfNeeded();
  await shot(page, 'suggest');
  await context.close();
}

/** Practice mode: the same seed and traffic level, with only what a controller practising alone needs. */
async function practiceMode(browser) {
  const context = await browser.newContext(CTX);
  const page = await open(context, URL, 'practice');
  await page.locator('#difficulty').selectOption('advanced'); // the seed field's default is SEED
  await startFrozen(page);
  await toConflict(page);
  await selectBusy(page);
  await shot(page, 'practice');
  await context.close();
}

async function twoWindows(browser) {
  const context = await browser.newContext(CTX);
  const instr = await open(context, URL + '?role=instructor');
  const trainee = await open(context, URL + '?role=trainee');
  await seeded(instr);
  await startFrozen(instr);
  await toConflict(instr);
  await instr.evaluate(() => window.__sim.fireNow(0));
  await instr.locator('#tab-instr').click();
  await shot(instr, 'instructor');
  // the exercise brief of the same scenario, at the bottom of the Instructor tab
  await instr.locator('#exBuild').click();
  await instr.locator('#exBrief h4', { hasText: 'Traffic profile' }).scrollIntoViewIfNeeded();
  await shot(instr, 'brief');
  // the frozen instructor window still sends a snapshot every second
  await trainee.waitForFunction(t => window.__sim && window.__sim.t === t, await instr.evaluate(() => window.__sim.t));
  await shot(trainee, 'trainee');
  await context.close();
}

/**
 * The Anthropic API, mocked: no request leaves the machine. Like the API it first asks for the findings
 * (a tool call), then answers with a draft built from them (the first findings, in their own words), so
 * it passes the same checks as a real one. The guide's pictures show the review, not Claude's wording.
 */
async function mockApi(context) {
  await context.route('https://api.anthropic.com/**', async route => {
    const body = JSON.parse(route.request().postData() || '{}');
    const results = body.messages.flatMap(m => (Array.isArray(m.content) ? m.content : [])).filter(c => c.type === 'tool_result');
    const msg = (content, stop) => ({ id: 'msg', type: 'message', role: 'assistant', model: body.model, content, stop_reason: stop, usage: { input_tokens: 21000, output_tokens: 1900, cache_read_input_tokens: 38000, cache_creation_input_tokens: 9000 } });
    let out;
    if (!results.length) out = msg([{ type: 'tool_use', id: 'tu1', name: 'list_findings', input: {} }], 'tool_use');
    else {
      // one finding of each of the first two kinds, by safety impact as the checks require: losses of separation, then STCA, then the rest
      const rank = x => (x.type === 'los' ? 0 : x.type === 'stca_unresolved' ? 1 : 2), f = JSON.parse(results[0].content).sort((a, b) => rank(a) - rank(b));
      const kinds = f.filter((x, k) => f.findIndex(y => y.type === x.type) === k).slice(0, 2);
      out = msg([{ type: 'text', text: JSON.stringify({
        summary: 'A busy advanced session in ARGES. The observations below explain the first findings in order of safety impact; the rest are in the findings list.',
        observations: kinds.map(x => ({ text: `${x.text.replace(/\.$/, '')} (${[x.id, ...x.rests_on].join(', ')}).`, competency: x.competency, evidence: [x.id, ...x.rests_on] })),
        strengths: [],
        next_focus: [{ text: 'Act on an STCA alert within the first minute: give one of the pair a level that separates them at once.', competency: kinds[0].competency }, { text: 'Keep scanning the whole sector while working a conflict.', competency: 'Situational Awareness' }]
      }) }], 'end_turn');
    }
    await route.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify(out) });
  });
}

/** The AI debrief in the instructor window, with the API mocked; then the approved text in the trainee window. */
async function aiDebrief(browser) {
  const context = await browser.newContext(CTX);
  await mockApi(context);
  const instr = await open(context, URL + '?role=instructor');
  const trainee = await open(context, URL + '?role=trainee');
  await seeded(instr);
  await instr.locator('#traineeName').fill('Ana Pop');
  await startFrozen(instr);
  await work(instr, 3600, true);
  await instr.locator('#debrief').waitFor();
  await instr.locator('#debAi [data-act="key"]').click();
  await instr.locator('#aiKeyInput').fill('demo-key-for-the-guide');
  await instr.locator('#aiKeyRemember').check();
  await shot(instr, 'ai-key');
  await instr.locator('#aiKeyRemember').uncheck();
  await instr.locator('#aiKeySave').click();
  await instr.locator('#debAi').scrollIntoViewIfNeeded();
  await shot(instr, 'ai-draft');
  await instr.locator('#debAi [data-act="draft"]').click();
  await instr.locator('#debAi .ai-item').first().waitFor();
  const item = id => instr.locator(`#debAi .ai-item[data-item="${id}"]`);
  await item('summary').locator('[data-act="accept"]').click();
  await item('observation-1').locator('[data-act="edit"]').click();
  const first = await item('observation-1').locator('textarea').inputValue();
  await item('observation-1').locator('textarea').fill(`${first} Discuss giving one of the pair a level at once.`);
  await item('observation-1').locator('[data-act="save"]').click();
  await item('next_focus-2').locator('[data-act="delete"]').click();
  await item('observation-1').locator('[data-act="history"]').click();
  await instr.locator('#debAi h4').scrollIntoViewIfNeeded();
  await shot(instr, 'ai-review');
  await item('observation-1').locator('[data-act="history"]').click();
  const sid = instr.locator('#debAi .ai-ev button', { hasText: /^S\d+$/ }).first();
  await sid.click();
  await instr.locator('#aiSnap').scrollIntoViewIfNeeded();
  await shot(instr, 'ai-evidence');
  if (await instr.locator('#aiSnap .snap-far').count()) await instr.locator('#aiSnap .snap-far summary').click();
  await instr.locator('#aiSnap .snap-open').first().click();
  await shot(instr, 'ai-snapshot');
  await instr.locator('#snapClose').click();
  // finish the review: the approved text reaches the trainee window
  for (const id of ['observation-2', 'next_focus-1']) if (await item(id).count()) await item(id).locator('[data-act="accept"]').click();
  await trainee.locator('#debAiOk').waitFor();
  await trainee.locator('#debAiOk').scrollIntoViewIfNeeded();
  await shot(trainee, 'ai-trainee');
  await context.close();
}

fs.mkdirSync(out, { recursive: true });
build();
const srv = await serve();
const browser = await chromium.launch();
try {
  await solo(browser);
  await trafficLevels(browser);
  await history(browser);
  await practiceMode(browser);
  await twoWindows(browser);
  await aiDebrief(browser);
} finally {
  await browser.close();
  srv.kill();
}
for (const f of written) console.log(`docs/img/${f}  ${(fs.statSync(path.join(out, f)).size / 1024).toFixed(0)} KB`);
