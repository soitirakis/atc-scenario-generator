// Page loads for the e2e tests: wait for the bundled fonts, so text measurement (data blocks,
// overlays) is the same on every run and every machine.
export const fontsReady = page => page.evaluate(() => document.fonts.ready.then(() => document.fonts.size));
/**
 * The page in a mode: 'instructor' (the default here, everything shown, as the tests before Practice
 * mode expect) or 'practice'. It only sets a browser that has no mode yet, so a switch the test makes
 * survives a reload; mode null leaves the browser as it is (a first-time visitor gets Practice).
 */
export async function open(page, url, { mode = 'instructor' } = {}) {
  if (mode) await page.addInitScript(m => { try { if (!localStorage.getItem('atc.mode')) localStorage.setItem('atc.mode', m); } catch { /* no storage */ } }, mode);
  await page.goto(url);
  await fontsReady(page);
}
