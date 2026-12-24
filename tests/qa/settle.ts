import type { Page } from "@playwright/test";

export async function settle(page: Page) {
  await page.waitForLoadState("load");
  await page.waitForFunction(
    () =>
      !Array.from(
        document.querySelectorAll(
          '[aria-busy="true"],.animate-pulse,[role="status"],[class*="animate-spin"]',
        ),
      ).some((el) => {
        const r = el.getBoundingClientRect();
        const style = getComputedStyle(el);
        return (
          r.width > 0 &&
          r.height > 0 &&
          r.bottom > 0 &&
          r.top < innerHeight &&
          style.visibility !== "hidden" &&
          (el.matches('[aria-busy="true"],.animate-pulse,[class*="animate-spin"]') ||
            /loading/i.test(
              el.getAttribute("aria-label") ?? el.textContent ?? "",
            ))
        );
      }),
    undefined,
    { timeout: 10000 },
  );
  // Wait for webfonts, a 150 ms DOM quiet period (capped at 1 s, for late Convex updates), finite
  // CSS transitions/animations (capped at 500 ms), and two paint frames.
  await page.evaluate(async () => {
    await document.fonts.ready;
    await new Promise<void>((resolve) => {
      let quiet = setTimeout(done, 150);
      const cap = setTimeout(done, 1000);
      const observer = new MutationObserver(() => {
        clearTimeout(quiet);
        quiet = setTimeout(done, 150);
      });
      observer.observe(document.body, { subtree: true, childList: true, attributes: true, characterData: true });
      function done() {
        observer.disconnect();
        clearTimeout(quiet);
        clearTimeout(cap);
        resolve();
      }
    });
    const finite = document
      .getAnimations()
      .filter((animation) => animation.effect?.getComputedTiming().iterations !== Infinity)
      .map((animation) => animation.finished);
    if (finite.length) {
      await Promise.race([
        Promise.allSettled(finite),
        new Promise((resolve) => setTimeout(resolve, 500)),
      ]);
    }
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
}
