import { test, expect } from '@playwright/test';
import { open } from './load.js';

// A trainee's session compared with a reference run of the same scenario and seed: three sessions run
// with "Run again (same seed)", one marked as the reference, another compared with it (table and
// trajectories, synced with the replay), then every run's resolution of a conflict. Desktop and phone.
const noOverflow = page => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
const secs = async page => { const [m, s] = (await page.locator('#rpClock').textContent()).split(' / ')[0].split(':').map(Number); return m * 60 + s; };

/** One session to the end: assume everything; `resolveAfter` s after each STCA alert on assumed traffic, climb one aircraft 2000 ft (null: never). */
async function session(page, resolveAfter) {
  await page.evaluate(resolveAfter => {
    const s = window.__sim, seen = new Map();
    while (!s.ended) {
      for (const a of s.ac) if (a.ctl === 'pend' || a.noXfer) s.assume(a.id);
      if (resolveAfter !== null) for (const c of s.stca) {
        const key = [c.a.cs, c.b.cs].sort().join('/');
        if (!seen.has(key)) seen.set(key, s.t);
        const a = [c.a, c.b].find(x => x.ctl === 'ass');
        if (a && s.t - seen.get(key) === resolveAfter && !s.freqBusy()) s.clearLevel(a.id, Math.round(a.cfl) + 20);
      }
      s.step();
    }
  }, resolveAfter);
  await expect(page.locator('#debrief')).toBeVisible();
}

test('mark a reference run, compare a session with it, then all runs of the scenario', async ({ page }) => {
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await open(page, '/');
  await page.locator('#pausedStart').click();
  await page.locator('#playBtn').click(); // frozen: the script drives the clock
  await session(page, 5); // the reference
  await expect(page.locator('#rpOpen')).toBeVisible({ timeout: 10000 });
  await page.locator('#rpOpen').click();
  await expect(page.locator('#rpRef')).toContainText('No other session on this scenario and seed to compare with.');
  await page.locator('#rpRef [data-ref-act="mark"]').click();
  await expect(page.locator('#rpIsRef')).toHaveText('Reference run for this scenario');
  for (const after of [60, null]) { // two more sessions of the same scenario and seed
    await page.locator('#debRestart').click();
    await page.locator('#pausedStart').click(); await page.locator('#playBtn').click();
    await session(page, after);
  }
  // the last one (never resolved) with the reference
  await expect(page.locator('#rpOpen')).toBeVisible({ timeout: 10000 });
  await page.locator('#rpOpen').click();
  await expect(page.locator('#rpRef')).toContainText('Reference:');
  await page.locator('#rpRef [data-ref-act="compare"]').click();
  await expect(page.locator('#rpCmp h5')).toHaveText('Compared with the reference run', { timeout: 15000 });
  const items = page.locator('#rpCmp [data-cmp-sel]');
  expect(await items.count()).toBeGreaterThan(0);
  await expect(items.first()).toHaveText(/^K1 \S+ \/ \S+$/);
  const first = page.locator('#rpCmp tbody tr').filter({ hasText: 'First action after the alert' }).first();
  await expect(first.locator('td').nth(0)).toHaveText(/^(none|no STCA alert|none after it.*)$/); // this session never resolved it
  await expect(first.locator('td').nth(1)).toHaveText(/^\d+ s after it/); // the reference did, 5 s after
  await expect(page.locator('#rpCmp tbody tr').filter({ hasText: 'Aircraft manoeuvred' }).first().locator('td').nth(1)).not.toHaveText('none');
  await expect(page.locator('#rpCmp')).toContainText('Facts only, no score.');
  // trajectories on the radar, synced with the replay: the reference's aircraft as REF, both colours
  const trails = await page.evaluate(() => window.__rpTrails());
  expect(trails.some(t => t.label.startsWith('REF '))).toBe(true);
  expect(new Set(trails.map(t => t.color)).size).toBe(2);
  const t0 = await secs(page);
  await page.locator('#rpSlider').fill(String(t0 + 60));
  const later = await page.evaluate(() => window.__rpTrails());
  expect(later.find(t => t.label.startsWith('REF ')).pts.length).toBeGreaterThan(trails.find(t => t.label.startsWith('REF ')).pts.length);
  // another item: the replay goes to 30 s before it
  if (await items.count() > 1) { await items.nth(1).click(); await expect(items.nth(1)).toHaveAttribute('aria-pressed', 'true'); }
  expect(await noOverflow(page)).toBe(true);

  // all runs: three sessions on this scenario
  await page.locator('#rpAll').check();
  await expect(page.locator('#rpCmp h5')).toHaveText('All runs of this scenario', { timeout: 15000 });
  await expect(page.locator('#rpCmp .rp-runs > span')).toHaveCount(3);
  await expect(page.locator('#rpCmp .rp-runs')).toContainText('(this session)');
  await expect(page.locator('#rpCmp .rp-runs')).toContainText('(reference)');
  const all = await page.evaluate(() => window.__rpTrails());
  expect(new Set(all.map(t => t.color)).size).toBe(3);
  expect(all.every(t => /^R[123] /.test(t.label))).toBe(true);
  await page.locator('#rpAll').uncheck();
  await expect(page.locator('#rpCmp h5')).toHaveText('Compared with the reference run');
  await page.locator('#rpRef [data-ref-act="stop"]').click();
  await expect(page.locator('#rpCmp')).toBeHidden();
  expect(await page.evaluate(() => window.__rpTrails())).toBeNull();
  // the live session is untouched by all of it
  expect(await page.evaluate(() => window.__sim.ended)).toBe(true);
  expect(await noOverflow(page)).toBe(true);
  expect(errors).toEqual([]);
});

test('a session of another seed cannot be compared: no reference offered', async ({ page }) => {
  await open(page, '/');
  await page.locator('#pausedStart').click(); await page.locator('#playBtn').click();
  await session(page, 5);
  await page.locator('#rpOpen').click();
  await page.locator('#rpRef [data-ref-act="mark"]').click();
  await page.locator('#debNew').click(); // a new seed
  await page.locator('#pausedStart').click(); await page.locator('#playBtn').click();
  await session(page, null);
  await page.locator('#rpOpen').click();
  await expect(page.locator('#rpRef')).toContainText('No other session on this scenario and seed to compare with.');
  await expect(page.locator('#rpRef [data-ref-act="compare"]')).toHaveCount(0);
});
