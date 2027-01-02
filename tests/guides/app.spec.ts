import AxeBuilder from "@axe-core/playwright";
import { expect, test, type FrameLocator, type Page } from "@playwright/test";
import { GUIDES } from "convex/shared/guides";
import { doByHand, drawPlainly, missingTexts, plainStep, watchTexts } from "./frame";

// The app's side: How to on a page, a guide's own address, the list and Share (host/host.tsx serves them over sample data).
const guide = GUIDES["stock.count"], COUNTS = "/admin/stock/counts";
const phase = (page: Page, name: string) => page.locator(`[data-phase="${name}"]`);
const sent = (page: Page) => page.evaluate(() => window.used);
declare global { interface Window { used: unknown[] } }
// Six times a reader's pace, except where the pace itself is tested.
test.beforeEach(async ({ page }, { tags }) => { watchTexts(page); await drawPlainly(page); if (!tags.includes("@pace")) await page.addInitScript(() => { window.guideHurry = 6; }); });
/** For a step at its own pace: longer than most waits, and never less than the slow browsers get (the config's `slow`). */
const played = () => ({ timeout: test.info().project.name === "chromium" ? 15_000 : 45_000 });
test.afterEach(() => { expect(missingTexts()).toEqual([]); });

test("How to plays the page's guide from step 1 and counts it once, at the end", { tag: "@pace" }, async ({ page }) => {
  await page.goto(COUNTS);
  await page.getByRole("button", { name: "How to" }).click();
  const dialog = page.getByRole("dialog", { name: "Count stock" });
  await expect(phase(page, "held")).toHaveAttribute("data-step", "enter");
  await dialog.getByRole("button", { name: "Next" }).click();
  await expect(page.locator('[data-phase="held"][data-step="zero"]')).toBeVisible();
  await dialog.getByRole("button", { name: "Step 5" }).click();
  await expect(page.locator('[data-phase="held"][data-step="send"]')).toBeVisible();
  await dialog.getByRole("button", { name: "Not yet" }).click();
  await dialog.getByRole("group", { name: "Where did you get stuck?" }).getByRole("button", { name: "Step 3" }).click();
  expect(await sent(page)).toEqual([]);
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect.poll(() => sent(page)).toEqual([{ guide: "stock.count", finished: true, helped: false, stuckAt: 2 }]);
  await expect(page.getByRole("button", { name: "How to" })).toBeFocused();
});

test("nothing of the guide is fetched before How to is wanted", async ({ page }) => {
  const asked: string[] = [];
  page.on("request", (request) => asked.push(new URL(request.url()).pathname));
  await page.goto(COUNTS);
  await expect(page.getByRole("button", { name: "How to" })).toBeVisible();
  expect(asked.filter((path) => path.startsWith("/guide-stage/") || /HowToDialog|Walkthrough/.test(path))).toEqual([]);
});

/** The page takes this browser for a phone's: a finger, no mouse (not every browser here can pretend to be one). */
const finger = (page: Page) => page.addInitScript(() => {
  const real = window.matchMedia.bind(window);
  window.matchMedia = (query) => real(query.replace("(pointer: fine)", "(pointer: none)"));
});

test("the step's picture is there before the screen, and the screen takes its place", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 780 });
  let go = () => {};
  const held = new Promise<void>((resolve) => { go = resolve; });
  await page.route("**/guide-stage/**", async (route) => { await held; await route.continue(); });
  await page.goto(COUNTS);
  await page.getByRole("button", { name: "How to" }).click();
  const picture = phase(page, "loading").locator("img");
  await expect(picture).toBeVisible();
  expect(await picture.evaluate((image: HTMLImageElement) => image.naturalWidth)).toBeGreaterThan(0);
  go();
  await expect(phase(page, "playing").or(phase(page, "held"))).toBeVisible();
  await expect(picture).toHaveCount(0);
});

test("a picture that does not come, or is no longer wanted, never keeps the screen away", async ({ page }) => {
  await finger(page);
  await page.setViewportSize({ width: 390, height: 780 });
  await page.route("**/*.webp", () => undefined);
  await page.goto(COUNTS);
  await page.getByRole("button", { name: "How to" }).click();
  await expect(phase(page, "playing").or(phase(page, "held"))).toBeVisible();
  // A guide made for the computer first, on a phone: the picture is for the other screen, and is dropped as it loads.
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/admin/stock/valuation");
  await page.getByRole("button", { name: "How to" }).click();
  await expect(phase(page, "loading").locator("img")).toBeAttached();
  await page.getByRole("radio", { name: "Phone" }).click();
  await expect(phase(page, "playing").or(phase(page, "held"))).toBeVisible();
});

test("the screen waits for its picture only when its files have yet to come to a phone", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 780 });
  // Whether the screen was asked for in the same moment as its picture, each time a guide opens.
  await page.addInitScript(() => {
    const seen = new WeakSet<Element>(), together: boolean[] = [];
    Object.assign(window, { together });
    new MutationObserver(() => { for (const image of document.querySelectorAll('[data-phase="loading"] img')) if (!seen.has(image)) { seen.add(image); together.push(!!image.closest("[data-phase]")?.querySelector("iframe")); } }).observe(document, { childList: true, subtree: true });
  });
  const open = async () => { await page.getByRole("button", { name: "How to" }).focus(); await page.keyboard.press("Enter"); await expect(phase(page, "playing").or(phase(page, "held"))).toBeVisible(); };
  const together = () => page.evaluate(() => (window as unknown as { together: boolean[] }).together);
  await page.goto(COUNTS);
  await open();
  expect(await together(), "at a desk").toEqual([true]);
  await finger(page);
  await page.goto(COUNTS);
  await open();
  await page.keyboard.press("Escape");
  await open();
  expect(await together(), "on a phone: the first time, and again").toEqual([false, true]);
});

test("the list fetches a guide's files before one is picked, once", async ({ browser, browserName, baseURL }, info) => {
  // The server counts by visitor: each browser and each run is its own.
  const visitor = { userAgent: `guides-list-${info.testId}-${info.repeatEachIndex}-${info.retry}`, baseURL };
  // A private Safari window keeps files in memory only and drops some of them again. Staff use a normal one.
  const context = browserName === "webkit" ? await browser.browserType().launchPersistentContext(info.outputPath("profile"), visitor) : await browser.newContext(visitor);
  const page = await context.newPage();
  const sent = async () => ((await (await context.request.get("/sent")).json()) as string[]).filter((path) => /^\/guide-stage\/.+\.js$/.test(path));
  await page.goto("/admin/how-to");
  await expect.poll(async () => (await sent()).length).toBeGreaterThan(40);
  // The hidden frame says when it is done, and is gone.
  await expect(page.locator("iframe")).toHaveCount(0);
  const before = (await sent()).length;
  await page.getByRole("link", { name: /Count stock/ }).focus();
  await page.keyboard.press("Enter");
  await expect(phase(page, "playing").or(phase(page, "held"))).toBeVisible();
  const after = await sent();
  expect(new Set(after).size, "a file sent twice").toBe(after.length);
  expect(after.length - before).toBeLessThan(before);
  await context.close();
});

test("Bigger on a guide's own page counts one reader, and another screen keeps the step", async ({ page }) => {
  // Plays a guide four times over, at its own pace.
  test.setTimeout(Math.max(90_000, test.info().timeout));
  await page.goto("/admin/how-to/stock.count");
  await expect(phase(page, "held")).toBeVisible(played());
  await page.getByRole("button", { name: "Step 3" }).click();
  await expect(page.locator('[data-phase="held"][data-step="find"]')).toBeVisible(played());
  await page.getByRole("radio", { name: "Phone" }).click();
  await expect(page.locator('[data-phase="held"][data-step="find"]')).toBeVisible(played());
  await page.getByRole("button", { name: "Bigger" }).click();
  const dialog = page.getByRole("dialog", { name: "Count stock" });
  await expect(dialog.locator('[data-phase="held"][data-step="find"]')).toBeVisible(played());
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await page.getByRole("link", { name: "All guides" }).click();
  await expect.poll(() => sent(page)).toEqual([{ guide: "stock.count", finished: false }]);
});

test("Pause holds while a guide jumps to a later step", { tag: "@pace" }, async ({ page }) => {
  await page.goto(COUNTS);
  await page.getByRole("button", { name: "How to" }).click();
  await expect(phase(page, "held")).toBeVisible();
  await page.getByRole("button", { name: "Step 5" }).click();
  await page.getByRole("button", { name: "Pause" }).click();
  await page.waitForTimeout(5000);
  await expect(page.locator('[data-phase="paused"][data-step="send"]')).toBeVisible();
  await page.getByRole("button", { name: "Play", exact: true }).click();
  await expect(page.locator('[data-phase="held"][data-step="send"]')).toBeVisible();
});

for (const [name, viewport] of [["a short phone", { width: 360, height: 640 }], ["a phone on its side", { width: 640, height: 360 }]] as const) {
  test(`every step plays in the big view on ${name}`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await page.goto("/admin/how-to/stock.write_off");
    // On a narrow window the page scrolls to the player when the guide starts. A press in that moment lands beside the button.
    await expect(phase(page, "held")).toBeVisible(played());
    await page.getByRole("button", { name: "Bigger" }).click();
    const dialog = page.getByRole("dialog");
    for (const step of ["way", ...GUIDES["stock.write_off"].steps.map(({ id }) => id)]) {
      await expect(dialog.locator(`[data-phase="held"][data-step="${step}"]`)).toBeVisible(played());
      if (step !== "save") await dialog.getByRole("button", { name: "Next" }).click();
    }
  });
}

for (const [name, viewport] of [["phone", { width: 390, height: 780 }], ["computer", { width: 1280, height: 800 }]] as const) {
  test(`practice by hand from the page, ${name}`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await page.goto(COUNTS);
    await page.getByRole("button", { name: "How to" }).click();
    await expect(phase(page, "playing").or(phase(page, "held"))).toBeVisible();
    await page.getByRole("button", { name: "Try it yourself" }).click();
    const frame: FrameLocator = page.frameLocator("[data-phase] iframe");
    for (const step of guide.steps) {
      await expect(page.locator(`[data-phase="yours"][data-step="${step.id}"]`)).toBeVisible();
      await doByHand(frame, step);
    }
    await expect(page.getByText("You did it. The real screen works the same way.").locator("visible=true")).toBeVisible();
  });
}

test("the switch hides every way in", async ({ page }) => {
  await page.goto(`${COUNTS}?off`);
  await expect(page.getByText("Open count")).toBeVisible();
  await expect(page.getByRole("button", { name: "How to" })).toHaveCount(0);
  for (const path of ["/admin/how-to?off", "/admin/how-to/stock.count?off"]) {
    await page.goto(path);
    await expect(page.getByText("How-to guides are switched off.")).toBeVisible();
    await expect(page.locator("iframe")).toHaveCount(0);
  }
});

test("a link opens the guide at the way to the page, and a guide that is gone says so", async ({ page }) => {
  await page.goto("/admin/how-to/stock.count");
  await expect(page.locator('[data-step="way"][data-phase="held"]')).toBeVisible(played());
  await expect(page.getByRole("link", { name: "Open Counts" })).toHaveAttribute("href", COUNTS);
  await page.goto("/admin/how-to/stock.nothing");
  await expect(page.getByText("This guide isn’t here any more.")).toBeVisible();
});

test("the list finds a guide in both languages, and the choice of language stays", async ({ page }) => {
  await page.goto("/admin/how-to");
  await page.getByRole("searchbox").fill("นับ");
  await expect(page.getByRole("link", { name: /Count stock/ })).toBeVisible();
  await page.getByRole("searchbox").fill("no such thing");
  await expect(page.getByText("No guide for that yet.")).toBeVisible();
  await page.getByRole("radio", { name: "ไทย" }).click();
  await page.goto("/admin/how-to/stock.count");
  await expect(page.getByRole("heading", { name: "นับสต็อก" })).toBeVisible();
  // The app's own screens have no Thai in the admin, so buttons keep the name people see on them.
  await expect(page.getByText("ดูยอดรวม แล้วกด Send for review").locator("visible=true")).toBeVisible();
});

test("the owner sees what was asked for and has no guide yet; a manager does not", async ({ page }) => {
  await page.goto("/admin/how-to");
  const asked = page.getByRole("region", { name: "Asked for, no guide yet" });
  await expect(asked.getByRole("listitem")).toHaveText(["transfer stock between branches×3", "set a holiday"]);
  await page.goto("/admin/how-to?role=manager");
  await expect(page.getByRole("link", { name: /Count stock/ })).toBeVisible();
  await expect(asked).toHaveCount(0);
});

test("a frame that never comes leaves the steps as text, and trying again works", async ({ page }) => {
  await page.clock.install();
  await page.route("**/guide-stage/**", (route) => route.abort());
  await page.goto("/admin/how-to/stock.count");
  await expect(page.getByRole("heading", { name: "Count stock" })).toBeVisible();
  await page.clock.runFor(11_000);
  await expect(page.getByText("This guide can’t play right now. Here are its steps.").locator("visible=true")).toBeVisible();
  for (const step of guide.steps) await expect(page.getByText(plainStep(step)).locator("visible=true").first()).toBeVisible();
  // Also full screen on a phone, where the steps once lay over the button.
  await page.setViewportSize({ width: 390, height: 780 });
  await page.goto(COUNTS);
  await page.getByRole("button", { name: "How to" }).click();
  // The window's own file comes late on a busy machine, and its patience starts when it opens.
  await expect(page.getByRole("dialog").getByRole("button", { name: "Play" })).toBeVisible();
  await page.clock.runFor(11_000);
  await expect(page.getByRole("dialog").getByText(plainStep(guide.steps[4])).locator("visible=true").first()).toBeVisible();
  await page.unroute("**/guide-stage/**");
  await page.getByRole("button", { name: "Try again" }).click();
  await page.clock.resume();
  await expect(phase(page, "playing").or(phase(page, "held"))).toBeVisible();
});

test("Share gives the live link, or one page with every step", async ({ page, context, browserName, baseURL }) => {
  if (browserName === "chromium") await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.goto("/admin/how-to/stock.count");
  await page.getByRole("button", { name: "Share" }).click();
  const sheet = page.getByRole("dialog", { name: "Share this guide" }), whole = sheet.getByRole("region", { name: "One page" });
  await expect(sheet.getByRole("region")).toHaveCount(2);
  await expect(sheet.getByRole("img", { name: "QR code of this guide" })).toBeVisible();
  await sheet.getByRole("button", { name: "Copy link" }).click();
  if (browserName === "chromium") expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(`${baseURL}/admin/how-to/stock.count?openExternalBrowser=1`);

  const saved = async (title: string) => {
    const picture = whole.getByRole("img", { name: title });
    await expect(picture).toBeVisible();
    // Upright, and never so long that a chat shows it as a thread.
    const shape = await picture.evaluate((image: HTMLImageElement) => image.naturalHeight / image.naturalWidth);
    expect(shape).toBeGreaterThan(1.3);
    expect(shape).toBeLessThan(3.2);
    const file = page.waitForEvent("download");
    await whole.getByRole("button", { name: /Save picture|Saved/ }).click();
    return (await file).suggestedFilename();
  };
  expect(await saved("Count stock")).toBe("stock-count-en.jpg");
  // On paper: text, on one sheet.
  if (browserName === "chromium") expect((await page.pdf({ preferCSSPageSize: true })).toString("latin1").match(/\/Type \/Page\b/g)).toHaveLength(1);
  await whole.getByRole("radio", { name: "ไทย" }).click();
  expect(await saved("นับสต็อก")).toBe("stock-count-th.jpg");
});

test("the guide waits while Share is open, and goes on after", { tag: "@pace" }, async ({ page }) => {
  await page.goto(COUNTS);
  await page.getByRole("button", { name: "How to" }).click();
  await expect(phase(page, "playing")).toBeVisible();
  await page.getByRole("button", { name: "Share" }).click();
  await expect(page.getByRole("dialog", { name: "Share this guide" })).toBeVisible();
  await expect(phase(page, "paused")).toHaveCount(1);
  await page.keyboard.press("Escape");
  await expect(phase(page, "playing").or(phase(page, "held"))).toBeVisible();
});

test("a Share that can't load leaves the guide playing, however often it is pressed", { tag: "@pace" }, async ({ page }) => {
  await page.route(/ShareSheet/, (route) => route.abort());
  await page.goto(COUNTS);
  await page.getByRole("button", { name: "How to" }).click();
  await expect(phase(page, "playing")).toBeVisible();
  for (let i = 0; i < 2; i++) {
    await page.getByRole("button", { name: "Share" }).click();
    await expect(page.getByRole("dialog").getByRole("alert")).toBeVisible();
    await expect(phase(page, "playing").or(phase(page, "held"))).toBeVisible();
  }
});

test("on a phone, Share hands the link and the page to the phone's own share menu", async ({ page }) => {
  // The page glides to the guide as it starts; a press on something moving is not what is tested.
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.setViewportSize({ width: 390, height: 780 });
  await page.addInitScript(() => {
    const sent: unknown[] = [];
    Object.assign(window, { sent });
    Object.assign(navigator, { canShare: () => true, share: async ({ files, ...rest }: ShareData) => { sent.push({ ...rest, ...(files ? { files: files.map(({ name, type }) => `${name} ${type}`) } : {}) }); } });
  });
  await page.goto("/admin/how-to/stock.count");
  // On a phone the player comes first; the language, the screen and Share are behind one button.
  await page.getByRole("button", { name: "ไทย · Share" }).click();
  await page.getByRole("button", { name: "Share", exact: true }).click();
  const sheet = page.getByRole("dialog", { name: "Share this guide" });
  await sheet.getByRole("button", { name: "Send link" }).click();
  await sheet.getByRole("button", { name: "Send page" }).click();
  await expect(sheet.getByRole("button", { name: "Print" })).toHaveCount(0);
  expect(await page.evaluate(() => (window as unknown as { sent: unknown[] }).sent)).toEqual([
    { text: "Count stock", url: expect.stringContaining("/admin/how-to/stock.count") }, { files: ["stock-count-en.jpg image/jpeg"] },
  ]);
});

test("on a phone, the player is on the screen when a guide's page opens", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/admin/how-to/stock.count");
  const next = page.getByRole("button", { name: "Back" });
  await expect(next).toBeVisible();
  const box = (await next.boundingBox())!;
  expect(box.y + box.height).toBeLessThanOrEqual(844);
  await expect(page.getByRole("button", { name: "Share", exact: true })).toHaveCount(0);
});

test("no accessibility faults in the guide window, the list and Share", async ({ page }) => {
  const faults = async () => (await new AxeBuilder({ page }).exclude("iframe").analyze()).violations.map(({ id, nodes }) => `${id}: ${nodes[0]?.html}`);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/admin/how-to");
  expect(await faults()).toEqual([]);
  await page.goto(COUNTS);
  await page.getByRole("button", { name: "How to" }).click();
  await expect(phase(page, "ready")).toBeVisible();
  await page.waitForTimeout(400);
  expect(await faults()).toEqual([]);
  await page.getByRole("button", { name: "Share" }).click();
  await page.waitForTimeout(600);
  expect(await faults()).toEqual([]);
});

for (const [name, size] of Object.entries({ computer: { width: 1280, height: 800 }, phone: { width: 360, height: 700 } })) {
  test(`with two guides on a page, How to offers their names by keyboard (${name})`, async ({ page }) => {
    await page.setViewportSize(size);
    await page.goto("/admin/two-guides");
    const button = page.getByRole("button", { name: "How to" });
    await button.focus();
    await page.keyboard.press("Enter");
    const menu = page.getByRole("menu");
    await expect(menu.getByRole("menuitem")).toHaveText(["Count stock", "Take broken or lost items out of stock"]);
    expect((await new AxeBuilder({ page }).include("[role=menu]").analyze()).violations).toEqual([]);
    await page.keyboard.press("Escape");
    await expect(menu).toHaveCount(0);
    await expect(button).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(menu.getByRole("menuitem", { name: "Count stock" })).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await expect(menu.getByRole("menuitem", { name: "Take broken or lost items out of stock" })).toBeFocused();
    await page.keyboard.press("Enter");
    const guide = page.getByRole("dialog", { name: "Take broken or lost items out of stock" });
    await expect(guide).toBeVisible();
    await expect(menu).toHaveCount(0);
    await guide.getByRole("button", { name: "Close" }).click();
    await expect(button).toBeFocused();
    // A press elsewhere, Tab and a second press on the button all put the list away.
    for (const leave of [() => page.mouse.click(5, size.height - 5), () => page.keyboard.press("Tab"), () => button.click()]) {
      await button.click();
      await expect(menu).toBeInViewport({ ratio: 1 });
      await leave();
      await expect(menu).toHaveCount(0);
    }
  });
}

test("the Settings form has its guide, and it plays", async ({ page }) => {
  await page.goto("/admin/settings");
  await page.getByRole("button", { name: "How to" }).click();
  await expect(page.getByRole("dialog", { name: "Change the resort’s phone number" })).toBeVisible();
  await expect(phase(page, "held")).toHaveAttribute("data-step", "type");
});
