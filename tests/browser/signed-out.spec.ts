import { expect, test, type Page } from "@playwright/test";

/*
 * The window over a staff page whose sign-in ended by itself, on the real shell (admin-shell-fixture.tsx?signin=1).
 * Whoever is at the device now can't take it away, and can't see, reach or search the guests behind it; the person
 * who comes back finds the page and what they typed.
 */
type SignIn = "in" | "out" | "between" | "slow";
const signIn = (page: Page, state: SignIn) => page.evaluate((next) => (window as unknown as { setSignIn: (state: string) => void }).setSignIn(next), state);
/** The browser's own search in the page, from the start and round to it again. */
type Find = (text: string, matchCase: boolean, backwards: boolean, wrap: boolean) => boolean;
const GUEST = "foot spa tomorrow";
const cover = (page: Page) => page.getByTestId("signed-out-window");
const draft = (page: Page) => page.getByRole("textbox", { name: /reply/i });

async function open(page: Page) {
  await page.goto("/tests/browser/admin-shell.html?signin=1");
  await expect(page.getByText(GUEST)).toBeVisible();
  await draft(page).fill("Half a sentence");
}

/** Nothing of the page may be seen, focused, selected or found; `find` is the browser's own search on this page. */
async function expectCovered(page: Page) {
  await expect(cover(page)).toBeVisible();
  for (const text of [GUEST, "Guest in a panel", "Maya Lin"]) await expect(page.getByText(text).first()).toBeHidden();
  const seen = await page.evaluate((guest) => {
    const fields = [...document.querySelectorAll<HTMLElement>("input, textarea, button, a[href]")].filter((field) => !field.closest("[data-testid=signed-out-window]"));
    const focused = fields.filter((field) => { field.focus(); return document.activeElement === field; }).length;
    getSelection()!.selectAllChildren(document.body);
    const selected = getSelection()!.toString();
    getSelection()!.removeAllRanges();
    const find = (text: string) => (window as unknown as { find: Find }).find(text, false, false, true);
    return { fields: fields.length > 5, focused, selected: selected.includes(guest) || selected.includes("Guest in a panel"), found: find(guest) || find("Guest in a panel"), shown: document.body.innerText.includes(guest) };
  }, GUEST);
  expect(seen).toEqual({ fields: true, focused: 0, selected: false, found: false, shown: false });
}

for (const [device, viewport] of [["phone", { width: 390, height: 844 }], ["computer", { width: 1280, height: 900 }]] as const) {
  test(`nothing takes the signed-out window away, and the page behind it can't be read (${device})`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await open(page);
    expect(await page.evaluate((guest) => { (document.activeElement as HTMLElement).blur(); return (window as unknown as { find: Find }).find(guest, false, false, true); }, GUEST)).toBe(true);
    await signIn(page, "out");
    await expectCovered(page);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    for (let press = 0; press < 5; press++) await page.keyboard.press("Escape");
    await expectCovered(page);
    await page.mouse.click(viewport.width / 2, viewport.height - 20);
    await page.keyboard.press("Escape");
    await page.keyboard.press("Escape");
    await expectCovered(page);
    await page.evaluate(() => { for (const dialog of document.querySelectorAll("dialog")) dialog.close(); });
    await expectCovered(page);
    await page.evaluate(() => { for (const dialog of document.querySelectorAll("dialog")) dialog.removeAttribute("open"); });
    await expectCovered(page);
    await page.evaluate(() => (window as unknown as { fixtureRouter: { push: (href: string) => void } }).fixtureRouter.push("/admin/today"));
    await expectCovered(page);
    expect(await page.evaluate(() => document.body.dataset.navigation)).toBeUndefined();

    await signIn(page, "in");
    await expect(cover(page)).toHaveCount(0);
    await expect(page.getByText(GUEST)).toBeVisible();
    await expect(page.getByText("Guest in a panel")).toBeVisible();
    await expect(draft(page)).toHaveValue("Half a sentence");
    await draft(page).press("End");
    await draft(page).pressSequentially(" more");
    await expect(draft(page)).toHaveValue("Half a sentence more");
  });
}

test("signing in again keeps the page while it loads, and a slow one says so and can be tried again", async ({ page }) => {
  await page.clock.install();
  await page.setViewportSize({ width: 390, height: 844 });
  await open(page);
  for (const state of ["between", "slow"] as const) {
    await signIn(page, "out");
    await expectCovered(page);
    await signIn(page, state);
    await expectCovered(page);
    await page.clock.runFor(10_000);
    await expect(cover(page).getByRole("button", { name: "Try again" })).toHaveCount(0);
    await page.clock.runFor(6_000);
    await expect(cover(page).getByRole("alert")).toContainText("Signing in is taking longer than usual. Check the connection. What you typed is still here.");
    const again = cover(page).getByRole("button", { name: "Try again" });
    expect((await again.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    await again.click();
    await expect(again).toHaveCount(0);
    await page.clock.runFor(16_000);
    await expect(again).toBeVisible();
    await expectCovered(page);
    await signIn(page, "in");
    await expect(cover(page)).toHaveCount(0);
    await expect(draft(page)).toHaveValue("Half a sentence");
  }
});
