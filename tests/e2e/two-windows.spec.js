import { test, expect } from '@playwright/test';
import { open } from './load.js';

// The instructor and trainee windows are two pages in one browser context, the way two
// windows on one computer share a BroadcastChannel.
async function openBoth(page, context) {
  const errors = [];
  page.on('pageerror', e => errors.push(`instructor: ${e.message}`));
  await open(page, '/?role=instructor');
  const trainee = await context.newPage();
  trainee.on('pageerror', e => errors.push(`trainee: ${e.message}`));
  await open(trainee, '/?role=trainee');
  await expect(trainee.locator('#roleTag')).toHaveText('TRAINEE · linked');
  await expect(page.locator('#roleTag')).toHaveText('INSTRUCTOR · linked');
  return { instructor: page, trainee, errors };
}
const step = (page, s) => page.evaluate(s => { for (let i = 0; i < s; i++) window.__sim.step(); }, s);
const traineeSees = (trainee, fn, arg) => expect.poll(() => trainee.evaluate(fn, arg), { timeout: 5000 });

test('the trainee window follows the instructor session and sees only what a controller would know', async ({ page, context }) => {
  const { instructor, trainee, errors } = await openBoth(page, context);
  await expect(trainee.locator('#pausedTitle')).toHaveText('Session ready');
  const callsigns = await instructor.evaluate(() => window.__sim.ac.map(a => a.cs).sort());
  await traineeSees(trainee, () => window.__sim.ac.map(a => a.cs).sort()).toEqual(callsigns);

  // instructor-only parts are not in the trainee window
  for (const id of ['injList', 'stNext', 'tab-instr', 'speedSeg', 'playBtn', 'restartBtn', 'pausedStart']) await expect(trainee.locator('#' + id)).toBeHidden();
  await expect(trainee.locator('#country')).toBeDisabled();

  // run up to just before the first inject: the instructor is warned, the trainee is not
  await instructor.locator('#pausedStart').click();
  await instructor.locator('#playBtn').click(); // freeze
  const first = await instructor.evaluate(() => window.__sim.scenario.injects[0].min);
  await step(instructor, first * 60 - 90);
  expect(await instructor.evaluate(() => window.__sim.priorities().some(p => /^Inject in/.test(p.h)))).toBe(true);
  await traineeSees(trainee, () => window.__sim.t).toBeGreaterThan(0);
  await expect(trainee.locator('#prio')).not.toContainText('Inject in');
  await expect(trainee.locator('body')).not.toContainText('Session loaded');
  await expect(trainee.locator('#pausedTitle')).toHaveText('Frozen by the instructor');
  expect(errors).toEqual([]);
});

test('a clearance from the trainee window changes the instructor Sim', async ({ page, context }) => {
  const { instructor, trainee, errors } = await openBoth(page, context);
  await instructor.locator('#pausedStart').click();
  await instructor.locator('#playBtn').click();
  const { id, cs } = await instructor.evaluate(() => { const a = window.__sim.ac.find(x => x.ctl === 'ass'); return { id: a.id, cs: a.cs }; });
  await traineeSees(trainee, id => !!window.__sim.get(id), id).toBe(true);
  await trainee.evaluate(id => { window.__radar.sel = id; }, id);
  await expect(trainee.locator('#acBox .ac-head b')).toHaveText(cs);
  await trainee.locator('#cFl').selectOption('250');
  await trainee.locator('#bFl').click();
  await expect.poll(() => instructor.evaluate(id => window.__sim.get(id).cfl, id)).toBe(250);
  await expect(instructor.locator('#log')).toContainText(`${cs} descend FL250`);
  await traineeSees(trainee, id => window.__sim.get(id).cfl, id).toBe(250);
  expect(errors).toEqual([]);
});

test('the pseudo-pilot makes a request the trainee approves, and refuses a clearance', async ({ page, context }) => {
  const { instructor, trainee, errors } = await openBoth(page, context);
  await instructor.locator('#pausedStart').click();
  await instructor.locator('#playBtn').click();
  const [a, b] = await instructor.evaluate(() => window.__sim.ac.filter(x => x.ctl === 'ass' && !x.req).slice(0, 2).map(x => ({ id: x.id, cs: x.cs })));

  // speak as aircraft a: request a climb
  await instructor.evaluate(id => { window.__radar.sel = id; }, a.id);
  await instructor.locator('#tab-instr').click();
  await expect(instructor.locator('#ppFor')).toHaveText(`speaking as ${a.cs}`);
  await instructor.locator('#ppKind').selectOption('climb');
  await instructor.locator('#ppVal').fill('390');
  await instructor.locator('#ppBox button[data-pp="req"]').click();
  const item = trainee.locator('#prio .pi', { hasText: `${a.cs} requests climb FL390` });
  await expect(item).toBeVisible();
  await item.locator('button[data-a="ok"]').click();
  await expect.poll(() => instructor.evaluate(id => window.__sim.get(id).cfl, a.id)).toBe(390);

  // speak as aircraft b: refuse the next clearance
  await instructor.evaluate(id => { window.__radar.sel = id; }, b.id);
  await expect(instructor.locator('#ppFor')).toHaveText(`speaking as ${b.cs}`);
  await instructor.locator('#ppBox button[data-pp="next-refuse"]').click();
  const cfl = await instructor.evaluate(id => window.__sim.get(id).cfl, b.id);
  await instructor.evaluate(() => { const s = window.__sim; while (s.freqBusy()) s.step(); }); // the approval's readback
  const r = await trainee.evaluate(id => window.__sim.clearLevel(id, 250), b.id);
  expect(r).toEqual({ ok: false, msg: `${b.cs}: unable ${cfl > 250 ? 'descend' : 'climb'} FL250` });
  expect(await instructor.evaluate(id => window.__sim.get(id).cfl, b.id)).toBe(cfl);
  expect(errors).toEqual([]);
});

test('the instructor holds, edits and fires injects while the session runs', async ({ page, context }) => {
  const { instructor, errors } = await openBoth(page, context);
  await instructor.locator('#pausedStart').click();
  await instructor.locator('#tab-instr').click();
  const rows = instructor.locator('#tlList .inj-row');
  await rows.nth(0).locator('button[data-tl="hold"]').click();
  await expect(rows.nth(0)).toContainText('held');
  expect(await instructor.evaluate(() => window.__sim.scenario.injects[0].status)).toBe('held');

  await rows.nth(1).locator('button[data-tl="edit"]').click();
  await instructor.locator('#tlMin').fill('12');
  await instructor.locator('#tlType').selectOption('COORD_REQUEST');
  await instructor.locator('#tlList button[data-tl="save"]').click();
  expect(await instructor.evaluate(() => window.__sim.scenario.injects[1])).toMatchObject({ min: 12, type: 'COORD_REQUEST' });

  await rows.nth(0).locator('button[data-tl="fire"]').click();
  await expect(rows.nth(0)).toContainText('fired');
  expect(errors).toEqual([]);
});

test('a fired inject shows its result in the instructor list, live; the trainee sees no grading', async ({ page, context }) => {
  const { instructor, trainee, errors } = await openBoth(page, context);
  await instructor.locator('#pausedStart').click();
  await instructor.locator('#playBtn').click(); // freeze, so the test drives the clock
  await instructor.locator('#tab-instr').click();
  const row = instructor.locator('#tlList .inj-row').nth(0);
  await row.locator('button[data-tl="edit"]').click();
  await instructor.locator('#tlType').selectOption('CLIMB_REQUEST');
  await instructor.locator('#tlList button[data-tl="save"]').click();
  await row.locator('button[data-tl="fire"]').click();
  await expect(row.locator('.grade')).toHaveAttribute('data-grade', 'pending');
  await expect(row.locator('.grade')).toContainText('Answered within 60 s');

  await step(instructor, 61); // nobody answers the request
  await expect(row.locator('.grade')).toHaveAttribute('data-grade', /^(met|fail)$/);
  await expect(row.locator('.grade')).toContainText('Not met');
  await expect(row.locator('.grade')).toContainText(/no clearance or reply within 60 s \(requested FL\d{3}\)/);

  await traineeSees(trainee, () => window.__sim.t).toBeGreaterThan(60);
  await expect(trainee.locator('.grade')).toHaveCount(0);
  await expect(trainee.locator('body')).not.toContainText('not answered within 60 s');
  expect(errors).toEqual([]);
});

test('MTCD lists predicted conflicts in both windows', async ({ page, context }) => {
  const { instructor, trainee, errors } = await openBoth(page, context);
  await instructor.locator('#pausedStart').click();
  await instructor.locator('#playBtn').click(); // freeze
  await step(instructor, 10); // MTCD runs every 10 s
  const n = await instructor.evaluate(() => window.__sim.nets.mtcd.length);
  expect(n).toBeGreaterThan(0); // the built-in conflicts
  await expect(instructor.locator('#mtcd .mt')).toHaveCount(Math.min(n, 8));
  await expect(trainee.locator('#mtcd .mt')).toHaveCount(Math.min(n, 8));
  await trainee.locator('#mtcd .mt').first().click(); // selects one of the pair
  await expect(trainee.locator('#acBox')).not.toContainText('Click an aircraft');
  expect(errors).toEqual([]);
});

test('the trainee probes a level; it runs in the instructor Sim and the result comes back', async ({ page, context }) => {
  const { instructor, trainee, errors } = await openBoth(page, context);
  await instructor.locator('#pausedStart').click();
  const [a, b] = await instructor.evaluate(() => window.__sim.ac.filter(x => x.conflict).slice(0, 2).map(x => ({ id: x.id, cs: x.cs, cfl: Math.round(x.cfl) })));
  await traineeSees(trainee, id => !!window.__sim.get(id), a.id).toBe(true);
  await trainee.evaluate(id => { window.__radar.sel = id; }, a.id);
  await expect(trainee.locator('#bProbe')).toBeVisible();
  await trainee.locator('#cFl').selectOption(String(a.cfl));
  await trainee.locator('#bProbe').click();
  await expect(trainee.locator('#probeOut')).toContainText(b.cs); // the built-in conflict partner
  expect(errors).toEqual([]);
});

test('the trainee gives a clearance on the command line; it runs in the instructor Sim', async ({ page, context }) => {
  const { instructor, trainee, errors } = await openBoth(page, context);
  await instructor.locator('#pausedStart').click();
  await instructor.locator('#playBtn').click();
  const a = await instructor.evaluate(() => { const x = window.__sim.ac.find(q => q.ctl === 'ass' && !q.rcf); return { id: x.id, cs: x.cs, cfl: Math.round(x.cfl) }; });
  await traineeSees(trainee, id => !!window.__sim.get(id), a.id).toBe(true);
  await trainee.locator('#cmdLine').fill(`${a.cs} ${a.cfl + 20}`);
  await trainee.locator('#cmdLine').press('Enter');
  await expect.poll(() => instructor.evaluate(id => window.__sim.get(id).cfl, a.id)).toBe(a.cfl + 20);
  await expect(trainee.locator('#freqState')).toHaveText(`frequency busy · ${a.cs}`);
  await step(instructor, 10);
  await expect(trainee.locator('#log .p').first()).toContainText(`FL${a.cfl + 20}, ${a.cs}`); // the readback reaches the trainee
  expect(errors).toEqual([]);
});

test("the trainee window's radar view is logged in the instructor window, with its sim time; the instructor's own view is not", async ({ page, context }) => {
  const { instructor, trainee, errors } = await openBoth(page, context);
  await step(instructor, 90);
  const before = await instructor.evaluate(() => window.__views().length);
  await instructor.evaluate(() => { const R = window.__radar; R.zoomAt(R.V.w / 2, R.V.h / 2, 3); }); // the instructor's view: not logged
  await trainee.evaluate(() => { const R = window.__radar; R.zoomAt(R.V.w / 2, R.V.h / 2, 2); });
  await expect.poll(() => instructor.evaluate(() => window.__views().length), { timeout: 5000 }).toBeGreaterThan(before);
  const [last, tv] = await Promise.all([instructor.evaluate(() => window.__views().at(-1)), trainee.evaluate(() => { const V = window.__radar.V; return { hw: V.w / 2 / V.sc, cx: V.cx }; })]);
  expect(last.t).toBeGreaterThanOrEqual(90);
  expect(Math.abs(last.hw - tv.hw)).toBeLessThan(0.1);
  expect(errors).toEqual([]);
});

test('solo mode is unchanged: one window, inject list, no link', async ({ page }) => {
  await open(page, '/');
  await expect(page.locator('#roleTag')).toBeHidden();
  await expect(page.locator('#injList .inj-row').first()).toBeVisible();
  await expect(page.locator('#tab-instr')).toBeHidden();
  expect(await page.evaluate(() => window.__link)).toBeNull();
});
