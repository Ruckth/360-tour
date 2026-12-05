import { expect, test, type Page } from "@playwright/test";

/*
 * NAV-14/15 · The leave-page guard on the real router and browser history (leave-guard-fixture.tsx).
 * Chromium queues Back/Forward and fires popstate later, unlike the unit tests' DOM, so a held move
 * must put the browser back on the editor's own entry however many presses arrive. Invariant: after
 * Keep editing, the address, the router and the page all show the editor with the typed text.
 */
const DRAFT = "Late checkout at 2 PM";

type LeaveGuardWindow = Window & {
  leaveGuard: { router: { navigate: (options: { href: string }) => Promise<void>; state: { location: { pathname: string; searchStr: string } } } };
};

async function open(page: Page, ...paths: string[]) {
  await page.goto("/tests/browser/leave-guard.html");
  await expect(heading(page)).toHaveText("Start");
  for (const path of paths) await go(page, path);
}
async function go(page: Page, href: string) {
  await page.evaluate((to) => (window as unknown as LeaveGuardWindow).leaveGuard.router.navigate({ href: to }), href);
}
const heading = (page: Page) => page.locator("main h1");
const draft = (page: Page) => page.getByRole("textbox", { name: "Draft" });
const question = (page: Page) => page.getByRole("alertdialog", { name: "Discard unsaved changes?" });
/** The browser's address and the router's location, each as path and query. */
const where = (page: Page) => page.evaluate(() => {
  const { pathname, searchStr } = (window as unknown as LeaveGuardWindow).leaveGuard.router.state.location;
  return { browser: location.pathname + location.search, router: pathname + searchStr };
});
/** Holds for a while, so a move still on its way would show. */
async function settledOn(page: Page, path: string) {
  await expect.poll(() => where(page)).toEqual({ browser: path, router: path });
  await page.waitForTimeout(400);
  expect(await where(page)).toEqual({ browser: path, router: path });
}
/** History moves requested in separate tasks, before the browser has finished the first. */
async function traverse(page: Page, ...deltas: number[]) {
  await page.evaluate((moves) => moves.forEach((delta, i) => setTimeout(() => history.go(delta), i)), deltas);
}

for (const presses of [1, 2, 3]) {
  test(`${presses} quick Back press(es): Keep editing keeps the editor, its address and the text`, async ({ page }) => {
    await open(page, "/hotel", "/reports", "/editor");
    await draft(page).fill(DRAFT);
    await traverse(page, ...Array<number>(presses).fill(-1));
    await question(page).getByRole("button", { name: "Keep editing" }).click();
    await expect(question(page)).toBeHidden();
    await settledOn(page, "/editor");
    await expect(heading(page)).toHaveText("Editor");
    await expect(draft(page)).toHaveValue(DRAFT);

    // The guard still holds, and Discard goes one page back, with the address and router together.
    await traverse(page, -1);
    await question(page).getByRole("button", { name: "Discard" }).click();
    await settledOn(page, "/reports");
    await expect(heading(page)).toHaveText("Reports");
  });
}

test("quick Back presses then Discard leave once, to the page the first press reached", async ({ page }) => {
  await open(page, "/hotel", "/reports", "/editor");
  await draft(page).fill(DRAFT);
  await traverse(page, -1, -1, -1);
  await question(page).getByRole("button", { name: "Discard" }).click();
  await settledOn(page, "/reports");
  await expect(heading(page)).toHaveText("Reports");
  await expect(question(page)).toBeHidden();
});

test("a page change while the question is open closes it, and the next Back still asks", async ({ page }) => {
  await open(page, "/editor", "/hotel", "/reports");
  await traverse(page, -2);
  await expect(heading(page)).toHaveText("Editor");
  await draft(page).fill(DRAFT);

  // Forward two entries asks; the browser goes back to the editor while staff decide.
  await traverse(page, 2);
  await expect(question(page)).toBeVisible();
  await settledOn(page, "/editor");
  // A search that keeps the text is pushed meanwhile, which drops the entries Forward would reach.
  await go(page, "/editor?q=villa");
  await expect(question(page)).toBeHidden();
  await settledOn(page, "/editor?q=villa");
  await expect(draft(page)).toHaveValue(DRAFT);

  // Back to the search-less entry keeps the text; Back past it, off the editor, asks.
  await traverse(page, -1);
  await settledOn(page, "/editor");
  await traverse(page, -1);
  await expect(question(page)).toBeVisible();
  await question(page).getByRole("button", { name: "Keep editing" }).click();
  await settledOn(page, "/editor");
  await expect(draft(page)).toHaveValue(DRAFT);
});
