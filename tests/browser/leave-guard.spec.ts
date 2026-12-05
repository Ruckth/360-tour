import { expect, test, type Page } from "@playwright/test";

/*
 * NAV-14/15 · The leave-page guard on the real router and browser history (leave-guard-fixture.tsx).
 * Chromium queues Back/Forward and fires popstate later, unlike the unit tests' DOM, so a held move
 * must put the browser back on the editor's own entry however many presses arrive, and whatever
 * happens meanwhile. Invariant: after Keep editing, the address, the router and the page all show the
 * editor with the typed text, and every history entry is still where it was.
 */
const DRAFT = "Late checkout at 2 PM";

type LeaveGuardWindow = Window & {
  leaveGuard: {
    router: {
      navigate: (options: { href: string; replace?: boolean }) => Promise<void>;
      state: { location: { pathname: string; searchStr: string; hash: string } };
    };
    refusePageChanges: () => void;
  };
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
/** The browser's address and the router's location, each as path, query and hash. */
const where = (page: Page) => page.evaluate(() => {
  const { pathname, searchStr, hash } = (window as unknown as LeaveGuardWindow).leaveGuard.router.state.location;
  return { browser: location.pathname + location.search + location.hash, router: pathname + searchStr + (hash ? `#${hash}` : "") };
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
/** Back, then `meanwhile` as soon as the browser shows the page before: while the guard holds the move. */
async function backThen(page: Page, meanwhile: "replace search" | "save the work") {
  await page.evaluate((action) => {
    history.back();
    const poll = setInterval(() => {
      if (location.pathname !== "/reports") return;
      clearInterval(poll);
      if (action === "replace search") {
        void (window as unknown as LeaveGuardWindow).leaveGuard.router.navigate({ href: "/editor?q=villa", replace: true });
        return;
      }
      const box = document.querySelector("textarea")!;
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(box, "");
      box.dispatchEvent(new Event("input", { bubbles: true }));
    }, 1);
  }, meanwhile);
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

test("a URL write while Back is held waits until the browser is back, so no entry is overwritten", async ({ page }) => {
  await open(page, "/hotel", "/reports", "/editor");
  await draft(page).fill(DRAFT);
  await backThen(page, "replace search");
  // The search keeps the text, so the question stays open and the write lands on the editor's entry.
  await expect(question(page)).toBeVisible();
  await settledOn(page, "/editor?q=villa");
  await question(page).getByRole("button", { name: "Keep editing" }).click();
  await settledOn(page, "/editor?q=villa");
  await expect(draft(page)).toHaveValue(DRAFT);

  // /reports and /hotel are still behind it, one entry each.
  await traverse(page, -1);
  await question(page).getByRole("button", { name: "Discard" }).click();
  await settledOn(page, "/reports");
  await traverse(page, -1);
  await settledOn(page, "/hotel");
});

test("work saved while Back is held still brings the browser back to the page", async ({ page }) => {
  await open(page, "/hotel", "/reports", "/editor");
  await draft(page).fill(DRAFT);
  await backThen(page, "save the work");
  await settledOn(page, "/editor");
  await question(page).getByRole("button", { name: "Keep editing" }).click();
  await settledOn(page, "/editor");
  // Nothing to lose now: Back just goes.
  await traverse(page, -1);
  await settledOn(page, "/reports");
  await expect(question(page)).toBeHidden();
});

test("a Back pressed while the question is open but heard after Keep editing doesn't ask again", async ({ page }) => {
  await open(page, "/hotel", "/reports", "/editor");
  await draft(page).fill(DRAFT);
  await traverse(page, -1);
  await expect(question(page)).toBeVisible();
  await settledOn(page, "/editor");
  // Keep editing in the same task as the press, so the browser delivers the move after the dialog closed.
  await page.evaluate(() => {
    history.back();
    [...document.querySelectorAll("button")].find((button) => button.textContent === "Keep editing")!.click();
  });
  await settledOn(page, "/editor");
  await expect(question(page)).toBeHidden();
  await expect(draft(page)).toHaveValue(DRAFT);
});

test("Discard refused by another blocker leaves the next hash-only Back to the router", async ({ page }) => {
  await open(page, "/hotel", "/reports", "/editor", "/editor#notes");
  await draft(page).fill(DRAFT);
  await page.evaluate(() => (window as unknown as LeaveGuardWindow).leaveGuard.refusePageChanges());
  await traverse(page, -2);
  await question(page).getByRole("button", { name: "Discard" }).click();
  // The other blocker refuses /reports, and TanStack moves the browser back to the editor.
  await settledOn(page, "/editor#notes");
  await traverse(page, -1);
  await settledOn(page, "/editor");
  await expect(draft(page)).toHaveValue(DRAFT);
});
