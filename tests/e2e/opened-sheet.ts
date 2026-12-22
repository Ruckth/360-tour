import { expect, type Locator } from '@playwright/test';

/**
 * A sheet that opens ready to act ignores a press made just after (use-opening-guard, 700 ms from the frame it is first
 * on screen). Waits that out from when `control`, what the test presses in the sheet, is there: on a slow machine the
 * sheet comes late, and a wait that began at the tap that opened it is over before the guard's has started.
 */
export async function readingTheSheet(control: Locator) {
  await control.waitFor();
  await expect(control).toBeEnabled({ timeout: 30_000 });
  // The guard starts its count two frames after the sheet is ready.
  await control.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(done)))));
  await control.page().waitForTimeout(800);
}
