import { test, expect } from '@playwright/test';
import { open } from './load.js';

// Session replay in the debrief: a session with view changes, controller and instructor actions, run to the
// end; the record is checked by playing it again, then the replay is watched with its controls, markers,
// evidence jumps, the trainee's view rectangle and the dwell summary. Desktop and phone (412 px).
const noOverflow = page => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
const clock = page => page.locator('#rpClock');
const secs = async page => { const [m, s] = (await clock(page).textContent()).split(' / ')[0].split(':').map(Number); return m * 60 + s; };

async function playedSession(page) {
  await open(page, '/');
  await page.locator('#pausedStart').click();
  await page.locator('#playBtn').click(); // frozen: the script drives the clock
  await page.evaluate(async () => {
    const s = window.__sim, R = window.__radar, frame = () => new Promise(r => requestAnimationFrame(() => r()));
    const run = t => { while (s.t < t && !s.ended) { for (const a of s.ac) if (a.ctl === 'pend' || a.noXfer) s.assume(a.id); s.step(); } };
    R.fitSector(); await frame();
    run(60); R.zoomAt(R.V.w * 0.3, R.V.h * 0.3, 2.2); await frame(); // zoomed in on the north-west
    run(200); const a = s.ac.find(x => x.ctl === 'ass'); if (a) s.clearLevel(a.id, Math.round(a.cfl) + 20);
    s.fireNow(s.scenario.injects.findIndex(i => i.status === 'pending'));
    run(420); R.fitFir(); await frame(); // the whole FIR
    run(700); R.fitSector(); await frame();
    run(1e9);
  });
  await expect(page.locator('#debrief')).toBeVisible();
}

test('replay: checked against the record, watched with play, speeds, slider, markers, evidence jumps and the view rectangle', async ({ page }) => {
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await playedSession(page);
  const views = await page.evaluate(() => window.__views());
  expect(views.length).toBeGreaterThanOrEqual(3);
  await expect(page.locator('#rpState')).toHaveText('Every action is in the record: the replay is the session as it happened.', { timeout: 10000 });
  await expect(page.locator('#rpOpen')).toBeVisible();
  expect(await noOverflow(page)).toBe(true);

  await page.locator('#rpOpen').click();
  await expect(page.locator('#rpScope')).toBeVisible();
  await expect(clock(page)).toHaveText(/^00:00 \/ \d\d:\d\d$/);
  await expect(page.locator('#rpSpeed button')).toHaveText(['1×', '2×', '4×', '8×', '16×']);
  await page.locator('#rpSpeed button', { hasText: '16×' }).click();
  await expect(page.locator('#rpSpeed button', { hasText: '16×' })).toHaveAttribute('aria-pressed', 'true');
  await page.locator('#rpPlay').click();
  await expect(page.locator('#rpPlay')).toHaveText('Pause');
  await expect.poll(() => secs(page)).toBeGreaterThan(5);
  await page.locator('#rpPlay').click();
  await expect(page.locator('#rpPlay')).toHaveText('Play');
  const paused = await secs(page);
  await page.waitForTimeout(400);
  expect(await secs(page)).toBe(paused);

  // the slider, with the keyboard too
  await page.locator('#rpSlider').fill('600');
  await expect(clock(page)).toHaveText(/^10:00 /);
  await page.locator('#rpSlider').focus();
  await page.keyboard.press('ArrowRight');
  await expect(clock(page)).toHaveText(/^10:01 /);
  // the log as it was at that second
  const log = await page.locator('#rpLog div').first().textContent();
  expect(log).toMatch(/^(0\d|10):\d\d/);

  // markers: injects, STCA and findings; one replays from 30 s before its moment
  const marks = page.locator('#rpMarks .rp-mark');
  expect(await marks.count()).toBeGreaterThan(2);
  await expect(page.locator('#rpMarks .rp-mark.inject').first()).toBeAttached();
  const m = page.locator('#rpMarks .rp-mark.inject').first(), from = Number(await m.getAttribute('data-rp'));
  await m.focus(); await page.keyboard.press('Enter'); // markers are buttons: the keyboard reaches each, even where two touch on a phone
  await expect.poll(() => secs(page)).toBe(from);
  await page.locator('#rpMarks .rp-mark.finding').last().click();
  await expect.poll(() => secs(page)).toBe(Number(await page.locator('#rpMarks .rp-mark.finding').last().getAttribute('data-rp')));

  // evidence: a finding's "Replay from 30 s before"
  const fb = page.locator('#debFindings .rp-from').first();
  await expect(fb).toBeVisible();
  const ft = Number(await fb.getAttribute('data-rp'));
  await fb.click();
  await expect.poll(() => secs(page)).toBe(ft);
  // STCA findings say how long each aircraft had been outside the trainee's view, as information
  const fv = page.locator('#debFindings .find-view');
  if (await fv.count()) await expect(fv.first()).toHaveText(/^Trainee's view before (the alert|separation was lost) \(\d\d:\d\d\): \S+ (in view|outside it for \d\d:\d\d.*|not known); /);

  // the trainee's view: the rectangle follows the log; Follow fits the radar to it
  await page.locator('#rpSlider').fill('100');
  const box = await page.evaluate(() => window.__rpView());
  expect(box).toEqual(await page.evaluate(() => { const v = window.__views(); return v.filter(x => x.t <= 100).at(-1); }));
  await page.locator('#rpFollow').check();
  await expect.poll(() => page.evaluate(() => window.__rpFollowing())).toBe(true);
  await expect(page.locator('#rpDwell')).toContainText('By view width');
  await expect(page.locator('#rpDwell')).toContainText(/Logged for \d\d:\d\d of \d\d:\d\d\./);
  expect(await noOverflow(page)).toBe(true);
  // the live session is untouched by the replay
  expect(await page.evaluate(() => window.__sim.ended)).toBe(true);
  expect(errors).toEqual([]);
});

test('a record saved before replay was kept says so and offers no replay', async ({ page }) => {
  await playedSession(page);
  await page.locator('#debClose').click();
  await page.evaluate(() => window.__showRecord(r => { const { replay, views, ...old } = r; return { ...old, schemaVersion: 6 }; }));
  await expect(page.locator('#rpState')).toHaveText('This session was saved before every controller and instructor action was kept with it (records version 7), so it cannot be replayed exactly.');
  await expect(page.locator('#rpOpen')).toBeHidden();
  await expect(page.locator('#debFindings .rp-from')).toHaveCount(0);
});
