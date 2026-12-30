import { expect, test, type Page } from "@playwright/test";

/*
 * NAV-14/15 · The leave-page guard on the real router and browser history (leave-guard-fixture.tsx).
 * Chromium queues Back/Forward and fires popstate later, unlike the unit tests' DOM, so a held move
 * must put the browser back on the editor's own entry however many presses arrive, and whatever
 * happens meanwhile. Invariants: the question opens only once the browser is back, so while it is open
 * the address, the router and the page all show the editor; after Keep editing they still do, with the
 * typed text, and every history entry is still where it was.
 */
const DRAFT = "Late checkout at 2 PM";

type LeaveGuardWindow = Window & {
  leaveGuard: {
    router: {
      navigate: (options: { href: string; replace?: boolean; ignoreBlocker?: boolean }) => Promise<void>;
      state: { location: { pathname: string; searchStr: string; hash: string } };
      history: { location: { pathname: string } };
    };
    refusePageChanges: () => void;
    signOut: (out: boolean) => void;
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
/**
 * Back, then `meanwhile` as soon as the guard holds the move, while the browser still shows the page
 * before: when the guard moves the browser back, or when it asks, whichever comes first. Then `answer`
 * as soon as the question shows.
 */
async function backThen(page: Page, meanwhile: "replace search" | "save the work" | "save, dropping ?edit=1", answer?: "Discard") {
  await page.evaluate(({ action, answer }) => {
    const { router } = (window as unknown as LeaveGuardWindow).leaveGuard;
    let held = false;
    const hear = () => {
      if (held) return;
      held = true;
      observer.disconnect();
      Reflect.deleteProperty(history, "go");
      // Once the guard's own handling of the move is done.
      queueMicrotask(() => {
        if (action === "replace search") void router.navigate({ href: "/editor?q=villa", replace: true });
        else {
          const box = document.querySelector("textarea")!;
          Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(box, "");
          box.dispatchEvent(new Event("input", { bubbles: true }));
          // As a saved Stock sheet: its ?edit=1 is dropped, so Forward doesn't open it again.
          if (action === "save, dropping ?edit=1") void router.navigate({ href: "/editor", replace: true });
        }
        if (!answer) return;
        // After the save's URL write, as soon as the question shows.
        setTimeout(function press() {
          const button = [...document.querySelectorAll<HTMLButtonElement>('[role="alertdialog"] button')].find((node) => node.textContent === answer);
          if (button) button.click();
          else setTimeout(press, 1);
        });
      });
    };
    const observer = new MutationObserver(() => {
      if (document.querySelector('[role="alertdialog"]')) hear();
    });
    observer.observe(document.body, { childList: true, subtree: true });
    history.go = (delta?: number) => {
      History.prototype.go.call(history, delta);
      hear();
    };
    history.back();
  }, { action: meanwhile, answer });
}
/** Records, each time a question shows, where the address and the router are at that moment. */
async function recordQuestions(page: Page) {
  await page.evaluate(() => {
    const recorded = window as unknown as LeaveGuardWindow & { asked: { browser: string; router: string }[] };
    recorded.asked = [];
    let shown = false;
    new MutationObserver(() => {
      const showing = document.querySelector('[role="alertdialog"]') !== null;
      if (showing && !shown) {
        const { pathname, searchStr, hash } = recorded.leaveGuard.router.state.location;
        recorded.asked.push({ browser: location.pathname + location.search + location.hash, router: pathname + searchStr + (hash ? `#${hash}` : "") });
      }
      shown = showing;
    }).observe(document.body, { childList: true, subtree: true });
  });
  return () => page.evaluate(() => (window as unknown as { asked: { browser: string; router: string }[] }).asked);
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

test("the question opens once the browser is back, and presses while it is open fold into it", async ({ page }) => {
  await open(page, "/reports", "/editor", "/hotel");
  await traverse(page, -1);
  await settledOn(page, "/editor");
  await draft(page).fill(DRAFT);
  const asked = await recordQuestions(page);
  await traverse(page, -1);
  await expect(question(page)).toBeVisible();
  await settledOn(page, "/editor");
  // Forward, Back, and presses that cross: each goes back to the editor, and none asks again.
  await traverse(page, 1);
  await settledOn(page, "/editor");
  await traverse(page, -1);
  await settledOn(page, "/editor");
  await traverse(page, 1, -1, -1);
  await settledOn(page, "/editor");
  await expect(question(page)).toBeVisible();
  // Discard completes the press that asked: one page back.
  await question(page).getByRole("button", { name: "Discard" }).click();
  await settledOn(page, "/reports");
  await expect(heading(page)).toHaveText("Reports");
  expect(await asked()).toEqual([{ browser: "/editor", router: "/editor" }]);
});

test("a Forward queued just before Discard still leaves to the page Back reached", async ({ page }) => {
  await open(page, "/reports", "/editor", "/hotel");
  await traverse(page, -1);
  await settledOn(page, "/editor");
  await draft(page).fill(DRAFT);
  await traverse(page, -1);
  await expect(question(page)).toBeVisible();
  await settledOn(page, "/editor");
  // The Forward is on its way when Discard moves.
  await page.evaluate(() => {
    history.forward();
    [...document.querySelectorAll("button")].find((button) => button.textContent === "Discard")!.click();
  });
  await settledOn(page, "/reports");
  await expect(heading(page)).toHaveText("Reports");
  // Every entry is where it was: the editor, then /hotel, are ahead.
  await traverse(page, 1);
  await settledOn(page, "/editor");
  await traverse(page, 1);
  await settledOn(page, "/hotel");
});

test("a save while Back is held keeps its URL after Discard", async ({ page }) => {
  await open(page, "/hotel", "/reports", "/editor?edit=1");
  await draft(page).fill(DRAFT);
  await backThen(page, "save, dropping ?edit=1", "Discard");
  await settledOn(page, "/reports");
  await expect(heading(page)).toHaveText("Reports");
  // Forward returns to the saved page's URL, not to the sheet it closed.
  await traverse(page, 1);
  await settledOn(page, "/editor");
  await expect(draft(page)).toHaveValue("");
});

test("Reload while the question is open reloads the editor", async ({ page }) => {
  await open(page, "/hotel", "/reports", "/editor");
  await draft(page).fill(DRAFT);
  // The app's paths serve this page, as the app's server would.
  const html = await (await page.request.get("/tests/browser/leave-guard.html")).text();
  await page.route(/\/(start|hotel|reports|editor)(\?.*)?$/, (route) => route.fulfill({ contentType: "text/html", body: html }));
  const loads: string[] = [];
  page.on("request", (request) => {
    if (request.isNavigationRequest()) loads.push(new URL(request.url()).pathname);
  });
  const prompts: string[] = [];
  page.on("dialog", (dialog) => {
    prompts.push(dialog.type());
    void dialog.accept();
  });
  // Reload the moment the question shows.
  await page.evaluate(() => {
    const observer = new MutationObserver(() => {
      if (!document.querySelector('[role="alertdialog"]')) return;
      observer.disconnect();
      location.reload();
    });
    observer.observe(document.body, { childList: true, subtree: true });
    history.back();
  });
  // A new document: the fixture starts on /start.
  await expect(heading(page)).toHaveText("Start");
  expect(loads).toEqual(["/editor"]);
  expect(prompts).toEqual(["beforeunload"]);
});

test("Back on a clean page reaches the router at once, with no move of the guard's", async ({ page }) => {
  await open(page, "/reports", "/editor");
  const heard = await page.evaluate(async () => {
    const { router } = (window as unknown as LeaveGuardWindow).leaveGuard;
    let moves = 0;
    history.go = (delta?: number) => {
      moves += 1;
      History.prototype.go.call(history, delta);
    };
    // Added after the router's listener: it runs once the router has heard the move.
    const routerAt = new Promise<string>((resolve) => {
      addEventListener("popstate", () => resolve(router.history.location.pathname), { once: true });
    });
    history.back();
    const at = await routerAt;
    await new Promise((resolve) => setTimeout(resolve, 200));
    Reflect.deleteProperty(history, "go");
    return { at, moves };
  });
  expect(heard).toEqual({ at: "/reports", moves: 0 });
  await settledOn(page, "/reports");
  await expect(heading(page)).toHaveText("Reports");
});

test("Discard stays on the page when a push has dropped the entry it was going to", async ({ page }) => {
  // Hears every move the browser makes, including those the guard keeps from the router.
  await page.addInitScript(() => {
    addEventListener("popstate", () => (window as unknown as { onMove?: () => void }).onMove?.());
  });
  await open(page, "/editor", "/hotel");
  await traverse(page, -1);
  await settledOn(page, "/editor");
  await draft(page).fill(DRAFT);
  await traverse(page, 1);
  await expect(question(page)).toBeVisible();
  await settledOn(page, "/editor");
  // A Back is on its way when Discard moves, so Discard's move waits for the moves to pause. Meanwhile
  // a search is pushed, which drops /hotel.
  await page.evaluate(() => {
    const hooked = window as unknown as LeaveGuardWindow & { onMove?: () => void };
    hooked.onMove = () => {
      hooked.onMove = undefined;
      setTimeout(() => void hooked.leaveGuard.router.navigate({ href: "/editor?q=villa" }));
    };
    history.back();
    [...document.querySelectorAll("button")].find((button) => button.textContent === "Discard")!.click();
  });
  await settledOn(page, "/editor?q=villa");
  await expect(question(page)).toBeHidden();
  await expect(draft(page)).toHaveValue(DRAFT);
  // Nothing is ahead, and nothing was let through: Back past the editor asks again.
  await traverse(page, 1);
  await settledOn(page, "/editor?q=villa");
  await traverse(page, -1);
  await settledOn(page, "/editor");
  await traverse(page, -1);
  await expect(question(page)).toBeVisible();
  await question(page).getByRole("button", { name: "Keep editing" }).click();
  await settledOn(page, "/editor");
  await expect(draft(page)).toHaveValue(DRAFT);
});

test("Back to an entry the browser added itself is held like any other, and Discard lands there once", async ({ page }) => {
  await open(page, "/hotel", "/reports");
  // As typing #notes in the address bar: an entry TanStack never wrote, with no key of its own.
  await page.evaluate(() => {
    location.hash = "notes";
  });
  await settledOn(page, "/reports#notes");
  await go(page, "/editor");
  await expect(heading(page)).toHaveText("Editor");
  await draft(page).fill(DRAFT);
  const asked = await recordQuestions(page);
  await traverse(page, -1);
  await expect(question(page)).toBeVisible();
  await settledOn(page, "/editor");
  // Back again without answering: the editor and its text stay, and the one question stays open.
  await traverse(page, -1);
  await settledOn(page, "/editor");
  await expect(heading(page)).toHaveText("Editor");
  // By selector: the open dialog hides the page from the accessibility tree.
  await expect(page.locator("main textarea")).toHaveValue(DRAFT);
  await expect(question(page)).toBeVisible();
  await question(page).getByRole("button", { name: "Discard" }).click();
  await settledOn(page, "/reports#notes");
  await expect(heading(page)).toHaveText("Reports");
  expect(await asked()).toEqual([{ browser: "/editor", router: "/editor" }]);
  // Every entry is where it was.
  await traverse(page, -1);
  await settledOn(page, "/reports");
});

for (const { press, refused } of [
  { press: "Back", refused: false },
  { press: "Forward", refused: false },
  { press: "Back", refused: true },
] as const) {
  test(`a second ${press} queued with Discard${refused ? ", which another blocker refuses," : ""} still ends where the first ${press} went`, async ({ page }) => {
    const delta = press === "Back" ? -1 : 1;
    // The first press reaches /reports; a second one in the same direction would reach /hotel.
    if (press === "Back") await open(page, "/hotel", "/reports", "/editor");
    else {
      await open(page, "/editor", "/reports", "/hotel");
      await traverse(page, -2);
      await settledOn(page, "/editor");
    }
    await draft(page).fill(DRAFT);
    if (refused) await page.evaluate(() => (window as unknown as LeaveGuardWindow).leaveGuard.refusePageChanges());
    const asked = await recordQuestions(page);
    await traverse(page, delta);
    await expect(question(page)).toBeVisible();
    await settledOn(page, "/editor");
    // The second press is on its way when Discard is given.
    await page.evaluate((move) => {
      history.go(move);
      [...document.querySelectorAll("button")].find((button) => button.textContent === "Discard")!.click();
    }, delta);
    if (refused) {
      // The other blocker refuses /reports: the editor and its text stay, and nothing asks again.
      await settledOn(page, "/editor");
      await expect(question(page)).toBeHidden();
      await expect(draft(page)).toHaveValue(DRAFT);
    } else {
      await settledOn(page, "/reports");
      await expect(heading(page)).toHaveText("Reports");
      await expect(question(page)).toBeHidden();
    }
    expect(await asked()).toHaveLength(1);
  });
}

/** Loads the fixture as a browser without the Navigation API, where the guard has only TanStack's numbers. */
async function openWithoutNavigationApi(page: Page, path: string) {
  await page.addInitScript(() => Reflect.deleteProperty(window, "navigation"));
  await open(page, path);
  expect(await page.evaluate(() => "navigation" in window)).toBe(false);
}

for (const api of [true, false]) {
  test(`a jump from the Back menu past a plain #anchor keeps the text and asks once${api ? "" : ", without the Navigation API"}`, async ({ page }) => {
    if (api) await open(page, "/reports");
    else await openWithoutNavigationApi(page, "/reports");
    // A plain anchor, as on the public pages: an entry TanStack never wrote, after which it numbers
    // /editor as it numbered /reports.
    await page.evaluate(() => {
      const anchor = document.createElement("a");
      anchor.href = "#about";
      document.body.append(anchor);
      anchor.click();
      anchor.remove();
    });
    await settledOn(page, "/reports#about");
    await go(page, "/editor");
    await draft(page).fill(DRAFT);
    const asked = await recordQuestions(page);
    // As picking /reports from the Back menu.
    await traverse(page, -2);
    await expect(question(page)).toBeVisible();
    await expect(page.locator("main textarea")).toHaveValue(DRAFT);
    if (api) {
      // The browser's own positions find the editor's entry: the address is back on it while asking.
      await settledOn(page, "/editor");
      expect(await asked()).toEqual([{ browser: "/editor", router: "/editor" }]);
      await question(page).getByRole("button", { name: "Discard" }).click();
      await settledOn(page, "/reports");
      await expect(heading(page)).toHaveText("Reports");
      return;
    }
    // TanStack's numbers can't find it: the page keeps its text and asks, with the address where the
    // browser is, and Keep editing leaves it there.
    expect(await asked()).toEqual([{ browser: "/reports", router: "/editor" }]);
    await question(page).getByRole("button", { name: "Keep editing" }).click();
    await expect(question(page)).toBeHidden();
    await expect(heading(page)).toHaveText("Editor");
    await expect(draft(page)).toHaveValue(DRAFT);
    await page.waitForTimeout(400);
    expect(await where(page)).toEqual({ browser: "/reports", router: "/editor" });
    expect(await asked()).toHaveLength(1);
  });

  test(`Discard to an entry TanStack never wrote${api ? " lands on it" : ", without the Navigation API, gives up within a few moves and asks again"}`, async ({ page }) => {
    if (api) await open(page, "/reports");
    else await openWithoutNavigationApi(page, "/reports");
    // As typing #notes, then #other, in the address bar: two entries TanStack never wrote, both read as its first.
    for (const hash of ["notes", "other"]) {
      await page.evaluate((fragment) => {
        location.hash = fragment;
      }, hash);
      await settledOn(page, `/reports#${hash}`);
    }
    await go(page, "/editor");
    await draft(page).fill(DRAFT);
    // As picking /reports#notes from the Back menu.
    await traverse(page, -2);
    await expect(question(page)).toBeVisible();
    await settledOn(page, "/editor");
    const asked = await recordQuestions(page);
    // Counts the guard's own moves from here.
    await page.evaluate(() => {
      const counted = window as unknown as { guardMoves: number };
      counted.guardMoves = 0;
      history.go = (delta?: number) => {
        counted.guardMoves += 1;
        History.prototype.go.call(history, delta);
      };
    });
    const guardMoves = () => page.evaluate(() => (window as unknown as { guardMoves: number }).guardMoves);
    await question(page).getByRole("button", { name: "Discard" }).click();
    if (api) {
      // The browser's own positions tell the two fragments apart: one move, onto /reports#notes.
      await settledOn(page, "/reports#notes");
      expect(await guardMoves()).toBe(1);
    } else {
      // By TanStack's numbers /reports#notes reads as /reports#other's twin: after three moves the guard
      // gives up, and the page keeps its text and asks again where the browser is.
      await expect(question(page)).toBeVisible();
      await expect(page.locator("main textarea")).toHaveValue(DRAFT);
      expect(await asked()).toEqual([{ browser: "/reports#other", router: "/editor" }]);
      await page.waitForTimeout(400);
      expect(await guardMoves()).toBe(3);
      // Discard now lets the router follow the browser.
      await question(page).getByRole("button", { name: "Discard" }).click();
      await settledOn(page, "/reports#other");
      expect(await guardMoves()).toBe(3);
      expect(await asked()).toHaveLength(1);
    }
    await expect(question(page)).toBeHidden();
    // Nothing is held any more: Back and Forward reach the router.
    await page.evaluate(() => Reflect.deleteProperty(history, "go"));
    const [back, forward] = api ? ["/reports", "/reports#notes"] : ["/reports#notes", "/reports#other"];
    await traverse(page, -1);
    await settledOn(page, back);
    await traverse(page, 1);
    await settledOn(page, forward);
  });
}

test("a page change while Discard's move waits wins over it", async ({ page }) => {
  await open(page, "/hotel", "/reports", "/editor");
  await draft(page).fill(DRAFT);
  await traverse(page, -1);
  await expect(question(page)).toBeVisible();
  await settledOn(page, "/editor");
  // As an access redirect, which skips the guard: a replace 20 ms after Discard, before its move.
  await page.evaluate(() => {
    [...document.querySelectorAll("button")].find((button) => button.textContent === "Discard")!.click();
    setTimeout(() => {
      void (window as unknown as LeaveGuardWindow).leaveGuard.router.navigate({ href: "/hotel", replace: true, ignoreBlocker: true });
    }, 20);
  });
  await settledOn(page, "/hotel");
  await expect(heading(page)).toHaveText("Hotel");
  // The editor's entry became /hotel, and /reports is still one Back away.
  await traverse(page, -1);
  await settledOn(page, "/reports");
});

test("after a sign-out by itself Back, a link and a new address leave the page and its text where they are, and ask nobody", async ({ page }) => {
  await open(page, "/hotel", "/editor");
  await draft(page).fill(DRAFT);
  await page.evaluate(() => (window as unknown as LeaveGuardWindow).leaveGuard.signOut(true));
  await traverse(page, -1);
  await settledOn(page, "/editor");
  await traverse(page, -1, -1);
  await settledOn(page, "/editor");
  await page.evaluate(() => { void (window as unknown as LeaveGuardWindow).leaveGuard.router.navigate({ href: "/reports" }); });
  await settledOn(page, "/editor");
  await expect(question(page)).toHaveCount(0);
  await expect(draft(page)).toHaveValue(DRAFT);
  // The sign-in window's own steps are hashes on this page.
  await page.evaluate(() => { location.hash = "/factor-one"; });
  await expect(draft(page)).toHaveValue(DRAFT);
  await page.evaluate(() => (window as unknown as LeaveGuardWindow).leaveGuard.signOut(false));
  await traverse(page, -2);
  await expect(question(page)).toBeVisible();
});
