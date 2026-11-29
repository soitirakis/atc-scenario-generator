import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import { open } from './load.js';

// The exercise brief in the instructor window: a headless run of the current scenario.
test('the instructor checks the exercise, reads the brief and exports it as PDF', async ({ page }, info) => {
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await open(page, '/?role=instructor');
  await page.locator('#tab-scenario').click();
  await page.locator('#libSel').selectOption('ro-nerdi-coordination');
  await page.locator('#libLoad').click();
  const before = await page.evaluate(() => ({ t: window.__sim.t, ac: window.__sim.ac.map(a => [a.cs, a.x, a.y]) }));

  await page.locator('#tab-instr').click();
  await expect(page.locator('#exState')).toHaveText('not checked');
  await expect(page.locator('#exPdf')).toBeDisabled();
  await expect(page.locator('#exLimit')).toHaveValue('12');
  await page.locator('#exBuild').click();
  const brief = page.locator('#exBrief');
  await expect(brief).toBeVisible();
  await expect(brief.locator('.ex-mark')).toHaveText('Training aid, not an official assessment');
  await expect(brief.locator('h3')).toHaveText('NERDI: coordination and transfer of control');
  await expect(brief.locator('.meta')).toContainText('seed 4412');
  for (const h of ['Warnings', 'Objective', 'Inject objectives', 'Hints', 'Competencies', 'Traffic profile', 'Events timeline', 'Expected controller actions', 'Assessment criteria']) await expect(brief.locator('h4').filter({ hasText: new RegExp(`^${h}$`) })).toHaveCount(1);
  await expect(brief.locator('svg.ch')).toHaveCount(1);
  await expect(brief.locator('svg.ch g title')).toHaveCount(30 + 5); // a bar per minute, a mark per inject
  await expect(brief.locator('.ex-act')).toHaveCount(5);
  await expect(brief.locator('.ex-none')).toHaveCount(0); // every inject finds a flight: the check run assumes them
  await expect(brief.locator('.ex-comp li')).toHaveCount(10);
  await expect(brief.locator('.ex-comp li', { hasText: 'not observed by the simulator' })).toHaveText(['Teamwork: not observed by the simulator', 'Self-Management & Continuous Development: not observed by the simulator']);
  await expect(brief.locator('figcaption')).toContainText('expected vertical movements (from requested and exit levels)');
  await expect(page.locator('#exState')).toHaveText('checked, no warnings');
  await expect(page.locator('#exState')).toHaveText(/^checked, /);
  // the live session is not touched
  expect(await page.evaluate(() => ({ t: window.__sim.t, ac: window.__sim.ac.map(a => [a.cs, a.x, a.y]) }))).toEqual(before);

  const [d] = await Promise.all([page.waitForEvent('download'), page.locator('#exPdf').click()]);
  expect(d.suggestedFilename()).toBe('brief-ro-ner-4412.pdf');
  const f = info.outputPath('brief.pdf'); await d.saveAs(f);
  expect(fs.readFileSync(f).subarray(0, 5).toString()).toBe('%PDF-');
  await expect(page.locator('#exMsg')).toHaveText('Downloaded brief-ro-ner-4412.pdf');

  // a lower load limit adds a warning; a changed scenario makes the brief out of date
  await page.locator('#exLimit').fill('3');
  await page.locator('#exBuild').click();
  await expect(brief.locator('.ex-warn')).toContainText('over the load limit of 3 flights');
  await page.locator('#exLimit').fill('0');
  await page.locator('#exBuild').click();
  await expect(page.locator('#exMsg')).toHaveText('Load limit: a whole number of flights from 1 to 60.');
  await page.evaluate(() => window.__sim.delayInject(0, 2));
  await expect(page.locator('#exState')).toHaveText('scenario changed: check it again');

  // no horizontal overflow at 400 px
  await page.setViewportSize({ width: 400, height: 860 });
  await page.locator('#exBuild').scrollIntoViewIfNeeded();
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
  expect(await brief.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
  expect(errors).toEqual([]);
});
