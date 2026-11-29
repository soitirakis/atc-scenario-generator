import { test, expect } from '@playwright/test';
import { open } from './load.js';

// Practice / Instructor switch in the solo window: Practice for a first-time visitor, remembered in
// this browser. Practice hides the instructor's tools; the Sim and the records are the same in both.
const overflow = page => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
const mode = page => page.evaluate(() => document.body.dataset.mode);
const traffic = page => page.evaluate(() => { const s = window.__sim; for (let i = 0; i < 120; i++) s.step(); return s.ac.map(a => [a.cs, a.x.toFixed(4), a.y.toFixed(4), a.fl.toFixed(2)]); });
// shown in Practice, and in Instructor too
const PRACTICE = ['#modeSeg', '#sector', '#difficulty', '#playBtn', '#pausedStart', '#scope', '#prio', '#cmdLine', '#voiceCtl', '#tab-live'];
// hidden in Practice, shown in Instructor
const INSTRUCTOR = ['#injList', '#stNext', '#tab-history', '#traineeName', '#instructorName'];
const SCENARIO_ONLY = ['#buildLocal', '#libSel', '#windTable', '#openTwo'];

test('a first-time visitor gets Practice: sector, traffic, Start, radar, priorities, command line, voice; no instructor tools', async ({ page }) => {
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await open(page, '/', { mode: null });
  expect(await mode(page)).toBe('practice');
  await expect(page.locator('#modeSeg [data-m="practice"]')).toHaveAttribute('aria-pressed', 'true');
  for (const s of PRACTICE) await expect(page.locator(s), s).toBeVisible();
  for (const s of INSTRUCTOR) await expect(page.locator(s), s).toBeHidden();

  // the Scenario tab is the controller's briefing only: no build, library, wind or two-window controls, no injects
  await page.locator('#tab-scenario').click();
  for (const s of SCENARIO_ONLY) await expect(page.locator(s), s).toBeHidden();
  await expect(page.locator('#scnSource')).toHaveText('briefing');
  await expect(page.locator('#scnCard')).not.toContainText('Injects');
  await page.locator('#tab-live').click();

  // instructor-only priorities and log lines are not shown
  await page.locator('#pausedStart').click();
  await page.locator('#playBtn').click(); // pause
  const first = await page.evaluate(() => window.__sim.scenario.injects[0].min);
  await page.evaluate(s => { for (let i = 0; i < s; i++) window.__sim.step(); }, first * 60 - 90);
  expect(await page.evaluate(() => window.__sim.priorities().some(p => p.instr))).toBe(true);
  await expect(page.locator('#prio')).not.toContainText('Inject in');
  await expect(page.locator('#log')).not.toContainText('Session loaded');

  // the debrief at the end: grading and findings, no record tools
  await page.evaluate(() => { const s = window.__sim; while (!s.ended) s.step(); });
  await expect(page.locator('#debrief')).toBeVisible();
  await expect(page.locator('#debInjects h4')).toHaveText(/^Injects: \d+\/\d+ objectives met$/);
  await expect(page.locator('#debFindings h4').first()).toHaveText(/^Findings \(\d+\)/);
  await expect(page.locator('#debPdf')).toBeVisible();
  for (const s of ['#debExport', '#debRemarksBox', '#debPdfProgressBox']) await expect(page.locator(s), s).toBeHidden();
  expect(await overflow(page)).toBeLessThanOrEqual(0);
  expect(errors).toEqual([]);
});

test('Instructor shows everything; the switch is remembered across a reload, both ways; no overflow at 400 px', async ({ page }) => {
  await open(page, '/', { mode: null });
  await page.setViewportSize({ width: 400, height: 860 });
  expect(await overflow(page)).toBeLessThanOrEqual(0);

  await page.locator('#modeSeg [data-m="instructor"]').click();
  expect(await mode(page)).toBe('instructor');
  for (const s of [...PRACTICE, ...INSTRUCTOR]) await expect(page.locator(s), s).toBeVisible();
  await page.locator('#tab-scenario').click();
  for (const s of SCENARIO_ONLY) await expect(page.locator(s), s).toBeVisible();
  await expect(page.locator('#scnCard')).toContainText('Injects');
  expect(await overflow(page)).toBeLessThanOrEqual(0);

  await page.reload();
  expect(await mode(page)).toBe('instructor');
  await expect(page.locator('#modeSeg [data-m="instructor"]')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#tab-history')).toBeVisible();

  // back to Practice from a tab Practice hides: the Live tab opens
  await page.locator('#tab-history').click();
  await page.locator('#modeSeg [data-m="practice"]').click();
  await expect(page.locator('#pane-live')).toBeVisible();
  await expect(page.locator('#tab-history')).toBeHidden();
  await page.reload();
  expect(await mode(page)).toBe('practice');
  await expect(page.locator('#injList')).toBeHidden();
  expect(await overflow(page)).toBeLessThanOrEqual(0);
});

test('only the view changes: the same traffic in both modes, and no switch in the two-window roles', async ({ page, context }) => {
  await open(page, '/', { mode: 'practice' });
  const a = await traffic(page);
  await page.locator('#modeSeg [data-m="instructor"]').click();
  await page.reload();
  expect(await mode(page)).toBe('instructor');
  expect(await traffic(page)).toEqual(a);

  for (const role of ['instructor', 'trainee']) {
    const p = await context.newPage();
    await open(p, `/?role=${role}`, { mode: null });
    await expect(p.locator('#modeSeg')).toBeHidden();
    await p.close();
  }
});
