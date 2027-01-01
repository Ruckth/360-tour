import { expect, test, type Page } from "@playwright/test";

/*
 * W1·L4 reader screens on canned checkout data, at the four audited widths (390 phone, 820 iPad
 * portrait with the keyboard open, 1180 iPad landscape, 1440 desktop), for every commerce design
 * state: no sideways scroll, 44×44 px touch targets, visible focus, masked codes only.
 * COMMERCE_SCREENS_EVIDENCE=<dir> also saves a screenshot per state, width and screen.
 */

const STATES = ["dark", "rehearsal", "live", "live-manager"] as const;
// 820 × 700: an iPad in portrait with the on-screen keyboard taking the bottom of the screen.
const WIDTHS = [
  { name: "390", width: 390, height: 844, touch: true },
  { name: "820-keyboard", width: 820, height: 700, touch: true },
  { name: "1180", width: 1180, height: 820, touch: true },
  { name: "1440", width: 1440, height: 900, touch: false },
] as const;
const EVIDENCE = process.env.COMMERCE_SCREENS_EVIDENCE;
const FULL_CODE = /\b[A-Z]{2,4}-[A-Z0-9]{4}-[A-Z0-9]{4}\b|GV[\s\-_.]{0,3}[A-Z0-9]{4}[\s\-_.]{0,3}[A-Z0-9]{4}/i;
// Audit r2 blocker 1: the spellings that survived round 1 (lowercase with hyphens, uppercase without separators).
const SPELLINGS = [{ slug: "lower", code: "gv-7k2m-q9xd" }, { slug: "compact", code: "GV7K2MQ9XD" }] as const;

async function open(page: Page, query: string) {
  await page.goto(`/tests/browser/commerce-screens.html?${query}`);
  await page.locator("[data-fixture-ready]").waitFor();
  await page.waitForTimeout(150);
}

/** Visible buttons narrower or shorter than 44 px (a 0.5 px rounding allowance). */
const smallTargets = (page: Page) => page.evaluate(() => [...document.querySelectorAll<HTMLElement>('[data-testid="receipt-view"] button, [role="dialog"] button')]
  .filter((el) => { const box = el.getBoundingClientRect(); return box.width > 0 && box.height > 0 && getComputedStyle(el).visibility !== "hidden"; })
  .filter((el) => { const box = el.getBoundingClientRect(); return box.width < 43.5 || box.height < 43.5; })
  .map((el) => `${el.getAttribute("aria-label") ?? el.textContent?.trim()} ${Math.round(el.getBoundingClientRect().width)}×${Math.round(el.getBoundingClientRect().height)}`));

const overflowX = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

for (const size of WIDTHS) {
  test.describe(`${size.name} px`, () => {
    test.use({ viewport: { width: size.width, height: size.height }, hasTouch: size.touch, isMobile: size.touch && size.width < 1000 });

    for (const state of STATES) {
      test(`${state}: checkout and the commerce receipt fit, with masked codes`, async ({ page }) => {
        await open(page, `commerce=${state}`);
        await expect(page.getByRole("tab", { name: "Frequent", exact: true }).first()).toBeVisible();
        expect.soft(await overflowX(page), "checkout sideways scroll").toBeLessThanOrEqual(0);
        if (EVIDENCE && (state === "dark" || state === "live")) await page.screenshot({ path: `${EVIDENCE}/${state}-${size.name}-checkout.png` });

        await open(page, `commerce=${state}&receipt=1`);
        const receipt = page.getByTestId("receipt-view");
        await expect(receipt.getByRole("heading", { name: /Receipt/ }).first()).toBeVisible();
        expect.soft(await overflowX(page), "receipt sideways scroll").toBeLessThanOrEqual(0);
        await expect(page.getByLabel("Receipt", { exact: true }).getByText("GV-••••-Q9XD").first()).toBeAttached();
        expect(await page.locator("body").innerText()).not.toMatch(FULL_CODE);
        if (size.touch) expect.soft(await smallTargets(page), "targets under 44 × 44 px").toEqual([]);
        if (EVIDENCE && (state === "dark" || state === "live")) await page.screenshot({ path: `${EVIDENCE}/${state}-${size.name}-receipt.png`, fullPage: true });

        // Voucher value is spent on its own sale (v27): the redemption receipt.
        await open(page, `commerce=${state}&receipt=redemption`);
        await expect(page.getByLabel("Receipt", { exact: true }).getByText("Gift voucher GV-••••-7PAX")).toBeAttached();
        expect(await page.locator("body").innerText()).not.toMatch(FULL_CODE);
        expect.soft(await overflowX(page), "redemption receipt sideways scroll").toBeLessThanOrEqual(0);
      });
    }

    test("each of several vouchers on a receipt shows its whole title, on its own line on a phone", async ({ page }) => {
      await open(page, "commerce=dark&receipt=1");
      await expect(page.getByRole("button", { name: /History: / }).first()).toBeVisible();
      const seen = await page.locator("li").evaluateAll((items) => items.flatMap((item) => {
        const [title, button] = [item.querySelector(":scope > span"), item.querySelector(':scope > button[aria-label*="History: "]')];
        if (!title || !button) return [];
        const [a, b] = [title.getBoundingClientRect(), button.getBoundingClientRect()];
        return [{ text: title.textContent, whole: title.scrollWidth <= title.clientWidth && title.scrollHeight <= title.clientHeight, share: a.width / item.clientWidth, above: a.bottom <= b.top }];
      }));
      expect(seen.length).toBeGreaterThan(1);
      for (const title of seen) {
        expect(title.text).toBeTruthy();
        expect(title.whole).toBe(true);
        if (page.viewportSize()!.width < 640) expect(title).toMatchObject({ share: 1, above: true });
      }
    });

    test("Edit · History opens with visible focus, and Show guest hides staff", async ({ page }) => {
      await open(page, "commerce=dark&receipt=1");
      const trigger = page.getByRole("button", { name: /^Edit · History: Gold Wellness · 5 ×/ });
      await trigger.focus();
      const ring = await trigger.evaluate((el) => { const style = getComputedStyle(el); return style.outlineStyle !== "none" || style.boxShadow !== "none"; });
      expect.soft(ring, "focus is visible").toBe(true);
      await trigger.press("Enter");
      const sheet = page.getByTestId("edit-history");
      await expect(sheet.getByText("Extended through 28 May 2027")).toBeVisible();
      await expect(sheet.getByText("5 sessions left")).toBeVisible();
      await expect(sheet.getByRole("button", { name: "Extend" })).toBeEnabled();
      await expect(sheet.getByText("By Ploy · Health pause or extension")).toBeVisible();
      expect.soft(await overflowX(page), "history sideways scroll").toBeLessThanOrEqual(0);
      if (size.touch) expect.soft(await smallTargets(page), "history targets under 44 × 44 px").toEqual([]);
      if (EVIDENCE) await page.screenshot({ path: `${EVIDENCE}/history-${size.name}.png` });
      await sheet.getByRole("button", { name: "Show guest" }).click();
      await expect(sheet.getByRole("heading", { name: "Your history" })).toBeVisible();
      await expect(sheet.getByText(/By Ploy|By Nok/)).toHaveCount(0);
      await expect(sheet.getByRole("button", { name: "Extend" })).toHaveCount(0);
      if (EVIDENCE) await page.screenshot({ path: `${EVIDENCE}/history-guest-${size.name}.png` });
    });

    test("thirty package sessions are drawn in one or two lines, each kind in its own shape", async ({ page }) => {
      await open(page, "commerce=live&receipt=1&package=mixed");
      await page.getByRole("button", { name: /^Edit · History: Gold Wellness · 5 ×/ }).click();
      const panel = page.getByTestId("package-panel"), row = panel.locator("[data-session-row]");
      await expect(row.locator("svg")).toHaveCount(30);
      expect(await row.locator("svg").evaluateAll((all) => new Set(all.map((mark) => Math.round(mark.getBoundingClientRect().top))).size), "lines of dots").toBeLessThanOrEqual(2);
      expect(new Set(await row.locator("svg").evaluateAll((all) => all.map((mark) => mark.innerHTML))).size, "shapes").toBe(4);
      await panel.getByRole("button", { name: "Pass sessions on" }).click();
      await expect(page.getByTestId("pass-on-drawn")).toContainText("฿21,240 can still go back");
      expect.soft(await overflowX(page), "sideways scroll").toBeLessThanOrEqual(0);
      if (size.touch) expect.soft(await smallTargets(page), "targets under 44 × 44 px").toEqual([]);
      if (EVIDENCE) await page.screenshot({ path: `${EVIDENCE}/package-pass-on-${size.name}.png` });
    });

    test("Approvals lists both shapes of request and marks the stale one", async ({ page }) => {
      await open(page, "commerce=live");
      await page.getByTestId("approvals-button").click();
      const panel = page.getByRole("dialog", { name: "Approvals" });
      const requests = panel.getByTestId("approval-request");
      await expect(requests).toHaveCount(3);
      // One compact list; the stale edit expires first, so it is open with its own detail.
      await expect(panel.getByTestId("approval-stale")).toContainText("Expected revision 6, now 7");
      // Tapping another row opens it instead.
      await requests.nth(0).getByRole("button").click();
      await expect(requests.nth(0)).toContainText("Regular guest, birthday");
      await expect(panel.getByTestId("approval-stale")).toHaveCount(0);
      expect.soft(await overflowX(page), "approvals sideways scroll").toBeLessThanOrEqual(0);
      if (EVIDENCE) await page.screenshot({ path: `${EVIDENCE}/approvals-${size.name}.png` });
    });

    // Audit r1 finding 1: a full code typed into an item name never prints on the paper.
    test("the receipt paper masks a voucher code typed into an item name", async ({ page }) => {
      await open(page, "commerce=dark&receipt=1&typed=GV-7K2M-Q9XD");
      const paper = page.getByLabel("Receipt", { exact: true });
      // On a phone the paper starts folded under Receipt preview: open it as staff would.
      const preview = page.locator("summary", { hasText: "Receipt preview" });
      if (await preview.isVisible()) await preview.click();
      await expect(paper.getByText("Gift voucher GV-••••-Q9XD").first()).toBeVisible();
      expect(await page.locator("body").innerText()).not.toMatch(FULL_CODE);
      if (size.name === "820-keyboard") await page.getByRole("button", { name: "More receipt actions" }).focus();
      if (EVIDENCE) await page.screenshot({ path: `${EVIDENCE}/receipt-name-${size.name}.png`, fullPage: true });
    });

    for (const { slug, code } of SPELLINGS) {
      test(`the receipt paper and the paired display mask ${code} typed into an item name`, async ({ page }) => {
        await open(page, `commerce=dark&receipt=1&typed=${code}`);
        const preview = page.locator("summary", { hasText: "Receipt preview" });
        if (await preview.isVisible()) await preview.click();
        await expect(page.getByLabel("Receipt", { exact: true }).getByText("Gift voucher GV-••••-Q9XD").first()).toBeVisible();
        expect(await page.locator("body").innerText()).not.toMatch(FULL_CODE);
        if (EVIDENCE) await page.screenshot({ path: `${EVIDENCE}/typed-${slug}-${size.name}.png`, fullPage: true });
        await open(page, `display=order&typed=${code}`);
        await expect(page.getByText("Sunset cocktail GV-••••-Q9XD")).toBeVisible();
        expect(await page.locator("body").innerText()).not.toMatch(FULL_CODE);
        if (EVIDENCE) await page.screenshot({ path: `${EVIDENCE}/display-${slug}-${size.name}.png` });
      });
    }

    test("the paired display draws the PromptPay QR for the part asked, with who is paid", async ({ page }) => {
      await open(page, "display=order&promptpay=1");
      const qr = page.getByRole("img", { name: "Scan to pay ฿4,349.50 with PromptPay" });
      await qr.scrollIntoViewIfNeeded();
      await expect(qr).toBeInViewport();
      await expect(page.getByText("Cove Company Limited")).toBeVisible();
      expect.soft(await overflowX(page), "display sideways scroll").toBeLessThanOrEqual(0);
      if (EVIDENCE) await page.screenshot({ path: `${EVIDENCE}/display-promptpay-${size.name}.png` });
    });

    // Audit r2 blocker 2: a promoted manager's own newer requests fill the first page.
    test("Approvals reads past a first page with nothing to approve, never saying Nothing waiting", async ({ page }) => {
      await open(page, "queue=filtered");
      await expect(page.locator("[data-approval-count]")).toHaveText("1 waiting");
      await page.getByTestId("approvals-button").click();
      const panel = page.getByRole("dialog", { name: "Approvals" });
      await expect(panel.getByTestId("approval-request")).toHaveCount(1);
      await expect(panel).toContainText("Ploy asks for a ฿180 discount (15%)");
      await expect(panel).not.toContainText("Nothing waiting");
      await expect(panel.getByRole("button", { name: "Approve" })).toBeVisible();
      expect.soft(await overflowX(page), "approvals sideways scroll").toBeLessThanOrEqual(0);
      if (EVIDENCE) await page.screenshot({ path: `${EVIDENCE}/approvals-filtered-${size.name}.png` });
    });

    // Audit r3 (astra and sol) blocker 1: a gift voucher with no expiry (D20) reads like any other.
    test("a voucher with no expiry shows its mask and opens its own History in two taps", async ({ page }) => {
      await open(page, "commerce=dark&receipt=1&unlimited=1");
      const preview = page.locator("summary", { hasText: "Receipt preview" });
      if (await preview.isVisible()) await preview.click();
      const row = page.getByLabel("Receipt", { exact: true }).locator('[data-receipt-kind="voucher"]');
      await expect(row.locator("[data-voucher-mask]")).toHaveText("GV-••••-Q9XD");
      await expect(row).toContainText("No expiry");
      await expect(row).not.toContainText("Valid until");
      await page.getByRole("button", { name: "Edit · History: Gift voucher", exact: true }).click();
      const sheet = page.getByTestId("edit-history");
      await expect(sheet.getByText("Issued ฿1,000")).toBeVisible();
      await expect(sheet.getByText("Nothing recorded yet")).toHaveCount(0);
      expect.soft(await overflowX(page), "history sideways scroll").toBeLessThanOrEqual(0);
      if (size.name === "820-keyboard") await sheet.getByRole("button", { name: "Show guest" }).focus();
      if (EVIDENCE) await page.screenshot({ path: `${EVIDENCE}/unlimited-history-${size.name}.png` });
      await sheet.getByRole("button", { name: "Show guest" }).click();
      await expect(sheet.getByRole("heading", { name: "Your history" })).toBeVisible();
      await expect(sheet.getByText("Issued ฿1,000")).toBeVisible();
      expect(await page.locator("body").innerText()).not.toMatch(FULL_CODE);
    });

    // Audit r5 (astra): a cold open of a populated History flashed "Nothing recorded yet" while
    // Convex split its first page. Every frame is watched; the empty message is only for no rows.
    for (const fixture of [{ query: "history=cold", rows: true }, { query: "history=cold-empty", rows: false }]) {
      test(`a cold History open shows loading until ${fixture.rows ? "its rows arrive" : "the server says it is empty"}`, async ({ page }) => {
        await page.addInitScript(() => {
          const seen = { empty: false, loading: false };
          (window as unknown as { historySeen: typeof seen }).historySeen = seen;
          const check = () => {
            const sheet = document.querySelector('[data-testid="edit-history"]');
            if (!sheet) return;
            if (sheet.textContent?.includes("Nothing recorded yet")) seen.empty = true;
            if (sheet.querySelector('[role="status"], [aria-busy="true"], svg[class*="animate-spin"]')) seen.loading = true;
          };
          new MutationObserver(check).observe(document, { childList: true, subtree: true, characterData: true });
          const frame = () => { check(); requestAnimationFrame(frame); };
          requestAnimationFrame(frame);
        });
        await open(page, fixture.query);
        const sheet = page.getByTestId("edit-history");
        if (fixture.rows) await expect(sheet.getByTestId("history-entry")).toHaveCount(4);
        else await expect(sheet.getByText("Nothing recorded yet")).toBeVisible();
        const seen = await page.evaluate(() => (window as unknown as { historySeen: { empty: boolean; loading: boolean } }).historySeen);
        expect(seen).toEqual({ empty: !fixture.rows, loading: true });
        expect.soft(await overflowX(page), "history sideways scroll").toBeLessThanOrEqual(0);
      });
    }

    // Audit r3 (astra and sol) blocker 2: a contents edit keeps its before → after and is not a new price.
    // Audit r4 (astra): a change of eligible service names both treatments.
    test("staff History shows a package's quantity change, substitutions and service change beside the price-only control", async ({ page }) => {
      await open(page, "history=publish");
      const sheet = page.getByTestId("edit-history");
      const changes = sheet.getByTestId("history-changes");
      await expect(changes).toHaveText([
        "Massage: 5 → 6 sessions", "Contents: Massage 60 → Hot stone 60", "Price: ฿1,000 → ฿1,200",
        "Contents: Traditional Thai Massage → Aromatherapy Massage",
      ]);
      await expect(sheet.getByText("Changed for future sales")).toHaveCount(4);
      await expect(sheet.getByText("Updated eligible treatment")).toBeVisible();
      await expect(sheet).not.toContainText("Massage changed");
      await expect(sheet).not.toContainText("New price");
      expect.soft(await overflowX(page), "history sideways scroll").toBeLessThanOrEqual(0);
      if (size.touch) expect.soft(await smallTargets(page), "history targets under 44 × 44 px").toEqual([]);
      if (size.name === "820-keyboard") await sheet.getByRole("button", { name: "Show guest" }).focus();
      if (EVIDENCE) await page.screenshot({ path: `${EVIDENCE}/history-publish-${size.name}.png` });
    });

    // Audit r1 finding 2: shown to the guest, nothing staff-only on the screen behind is legible.
    test("Show guest covers every staff name behind the sheet", async ({ page }) => {
      await open(page, "commerce=dark&receipt=1");
      await page.getByRole("button", { name: /^Edit · History: Gold Wellness · 5 ×/ }).click();
      const sheet = page.getByTestId("edit-history");
      await sheet.getByRole("button", { name: "Show guest" }).click();
      await expect(sheet.getByRole("heading", { name: "Your history" })).toBeVisible();
      await page.waitForTimeout(300);
      const cover = await page.evaluate(() => {
        const dialog = document.querySelector('[data-testid="edit-history"]')!;
        const scrim = [...document.querySelectorAll<HTMLElement>('[data-state="open"]')].find((el) => el !== dialog && getComputedStyle(el).position === "fixed" && !el.contains(dialog));
        const rect = scrim?.getBoundingClientRect();
        const alpha = scrim ? (getComputedStyle(scrim).backgroundColor.match(/[\d.]+/g) ?? []).map(Number) : [];
        const staff = [...document.querySelectorAll<HTMLElement>('[data-testid="receipt-view"] *')]
          .filter((el) => el.children.length === 0 && /\b(Ploy|Nok)\b/.test(el.textContent ?? ""))
          .filter((el) => { const box = el.getBoundingClientRect(); return box.width > 0 && box.bottom > 0 && box.top < innerHeight && box.right > 0 && box.left < innerWidth; });
        const exposed = staff.filter((el) => {
          const box = el.getBoundingClientRect();
          const top = document.elementFromPoint(Math.min(innerWidth - 1, box.left + box.width / 2), Math.min(innerHeight - 1, box.top + box.height / 2));
          return !top || (top !== scrim && !dialog.contains(top));
        }).map((el) => el.textContent);
        return {
          staffOnScreen: staff.length,
          exposed,
          covers: Boolean(rect && rect.left <= 0 && rect.top <= 0 && rect.right >= innerWidth && rect.bottom >= innerHeight),
          opaque: alpha.length === 3 || alpha[3] === 1,
        };
      });
      // The receipt beneath names Ploy on the covered visit at iPad landscape and desktop widths.
      if (size.width >= 1180) expect(cover.staffOnScreen).toBeGreaterThan(0);
      expect(cover.exposed).toEqual([]);
      expect(cover.covers).toBe(true);
      expect(cover.opaque).toBe(true);
      expect(await page.locator("body").innerText()).not.toMatch(FULL_CODE);
      if (size.name === "820-keyboard") await sheet.getByRole("button", { name: "Staff view" }).focus();
      if (EVIDENCE) await page.screenshot({ path: `${EVIDENCE}/history-guest-${size.name}.png` });
    });

    // Audit r1 finding 7: About approvals, Close, Decline and Approve are 44 × 44 px with any pointer.
    test("Approvals controls are at least 44 × 44 px with any pointer", async ({ page }) => {
      await open(page, "commerce=live");
      await page.getByTestId("approvals-button").click();
      const panel = page.getByRole("dialog", { name: "Approvals" });
      await panel.getByTestId("approval-request").nth(0).getByRole("button").click();
      await expect(panel.getByRole("button", { name: "Approve" })).toBeVisible();
      const measured = await panel.evaluate((root) => ["About approvals", "Close", "Decline", "Approve"].map((name) => {
        const button = [...root.querySelectorAll<HTMLElement>("button")].find((el) => el.getAttribute("aria-label") === name || el.textContent?.trim() === name);
        const box = button?.getBoundingClientRect();
        return { name, width: Math.round(box?.width ?? 0), height: Math.round(box?.height ?? 0) };
      }));
      for (const { name, width, height } of measured) {
        expect.soft(width, `${name} width`).toBeGreaterThanOrEqual(44);
        expect.soft(height, `${name} height`).toBeGreaterThanOrEqual(44);
      }
      expect.soft(await overflowX(page), "approvals sideways scroll").toBeLessThanOrEqual(0);
      if (size.name === "820-keyboard") await panel.getByRole("button", { name: "Approve" }).focus();
      if (EVIDENCE) await page.screenshot({ path: `${EVIDENCE}/approvals-controls-${size.name}.png` });
    });
  });
}

test("the gift slip prints alone and whole, though its dialog is centred on the screen over a receipt", async ({ page }) => {
  const mm = 96 / 25.4;
  await page.setViewportSize({ width: 1180, height: 820 });
  await open(page, "commerce=live&receipt=1&slip=1");
  const paper = page.locator("[data-gift-slip-paper]");
  await expect(paper).toContainText("GV-7K2M-Q9XD");
  await page.emulateMedia({ media: "print" });
  const printed = (await paper.boundingBox())!;
  expect(printed.x).toBe(0);
  expect(printed.y).toBe(0);
  expect(printed.width).toBeCloseTo(80 * mm, 0);
  expect(printed.height).toBeLessThanOrEqual(150 * mm);
  await expect(page.locator(".pos-receipt")).toBeHidden();
  await expect(page.getByRole("button", { name: "Print" }).first()).toBeHidden();
});
