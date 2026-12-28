import { test, expect } from '@playwright/test';
import { open } from './load.js';

// The "?" beside the traffic level selector: opened and closed from the keyboard, the in-sector counts
// filled in from the sample sessions, readable without horizontal scrolling (the phone project at 412 px).
const noOverflow = page => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);

test('traffic levels panel: keyboard, counts filled in, focus back on the button', async ({ page }) => {
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await open(page, '/');
  const btn = page.locator('#diffHelp');
  await expect(btn).toHaveAccessibleName('What the traffic levels mean');
  // the button sits left of the selector
  const [b, s] = [await btn.boundingBox(), await page.locator('#difficulty').boundingBox()];
  expect(b.x + b.width).toBeLessThanOrEqual(s.x);

  await btn.focus();
  await page.keyboard.press('Enter');
  const dlg = page.locator('#diffDlg');
  await expect(dlg).toBeVisible();
  await expect(btn).toHaveAttribute('aria-expanded', 'true');
  await expect(page.locator('#diffClose')).toBeFocused();
  await expect(page.locator('.dh-level h4')).toHaveText(['Foundational', 'Intermediate selected', 'Advanced']);
  await expect(page.locator('.dh-level[aria-current="true"]')).toHaveAttribute('data-level', 'intermediate');
  // every level counted in the background
  await expect(page.locator('#diffBody')).not.toContainText('counting…', { timeout: 20000 });
  for (const l of ['foundational', 'intermediate', 'advanced']) await expect(page.locator(`.dh-level[data-level="${l}"] [data-f="sector"]`)).toHaveText(/^typically \d+, peak \d+ · \d+ simulated at once$/);
  await expect(page.locator('.dh-level[data-level="foundational"] [data-f="sector"]')).toContainText('7 simulated at once');
  await expect(page.locator('.dh-level[data-level="advanced"] [data-f="military"]')).toHaveText('Military area activation, 30 min sessions and longer');
  expect(await noOverflow(page)).toBe(true);
  // Tab stays in the panel; Escape closes it and gives the focus back
  await page.keyboard.press('Tab');
  await expect(page.locator('#diffClose')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(dlg).toBeHidden();
  await expect(btn).toBeFocused();
  await expect(btn).toHaveAttribute('aria-expanded', 'false');
  // opened again: the counts are kept, and Close works
  await page.keyboard.press(' ');
  await expect(page.locator('#diffBody')).not.toContainText('counting…');
  await page.locator('#diffClose').click();
  await expect(dlg).toBeHidden();
  expect(errors).toEqual([]);
});
