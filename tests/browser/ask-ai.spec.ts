import { expect, test, type Page } from "@playwright/test";

/*
 * Ask AI · the page on in-memory changes (ask-ai-fixture.tsx): the phone layout, focus after a new card, the
 * Tasks sheet's Escape, and Confirm then Undo with the keyboard alone.
 */
const PHONE = { width: 390, height: 844 };

async function open(page: Page, query = "") {
  // Resort midday, so "today", "Yesterday 23:48" and the other date forms never depend on when the suite runs.
  await page.clock.setFixedTime(new Date("2026-12-19T05:00:00Z"));
  await page.goto(`/tests/browser/ask-ai.html${query}`);
  await page.locator("[data-fixture-ready]").waitFor();
}

// The resort's own zone, whatever TZ the machine runs the suite in ("today" and "Yesterday" are read in the browser's zone).
test.use({ timezoneId: "Asia/Bangkok" });

/**
 * Pixels the page scrolls sideways (0 when it does not). The failure message names the elements that stick out past the
 * screen's right edge, so a CI failure (no screenshot there) says which one it is.
 */
const overflow = (page: Page) => page.evaluate(() => {
  const width = document.documentElement.clientWidth;
  const extra = document.documentElement.scrollWidth - width;
  if (extra <= 0) return 0;
  const name = (el: Element) => `<${el.tagName.toLowerCase()} class="${String(el.getAttribute("class") ?? "").slice(0, 60)}">`;
  const culprits: string[] = [];
  const range = document.createRange();
  for (const el of document.body.querySelectorAll<HTMLElement>("*")) {
    const box = el.getBoundingClientRect();
    if (box.width > 0 && box.right > width + 0.5) culprits.push(`${name(el)} "${(el.textContent ?? "").trim().slice(0, 30)}" right ${Math.round(box.right)} of ${width}`);
    // Text that runs past its own box (a nowrap label in a narrow cell) sticks out without its element doing so.
    for (const node of el.childNodes) {
      if (node.nodeType !== Node.TEXT_NODE || !node.textContent?.trim()) continue;
      range.selectNodeContents(node);
      const right = Math.max(0, ...[...range.getClientRects()].map((r) => r.right));
      if (right > width + 0.5) culprits.push(`${name(el)} text "${node.textContent.trim().slice(0, 30)}" right ${Math.round(right)} of ${width}`);
    }
  }
  throw new Error(`The page scrolls sideways by ${extra} px (screen ${width} px). Elements past the right edge:\n${culprits.slice(0, 12).join("\n")}`);
});

test.describe("phone", () => {
  test.use({ viewport: PHONE });

  for (const lang of ["en", "th"]) {
    test(`every card state fits 390 px without sideways scrolling (${lang})`, async ({ page }) => {
      await open(page, `?scenario=states&lang=${lang}`);
      expect(await page.locator('[role="group"][data-state]').count()).toBe(13);
      expect(await overflow(page)).toBe(0);
      // Each card and its rows stay inside the screen.
      const wide = await page.evaluate(() => [...document.querySelectorAll("[data-state]")].filter((card) => card.getBoundingClientRect().right > document.documentElement.clientWidth).length);
      expect(wide).toBe(0);
      // No value is clipped by its card: every row's content stays inside the row.
      const clipped = await page.evaluate(() => [...document.querySelectorAll("dd *")].filter((el) => el.getBoundingClientRect().right > (el.closest("dd")!.getBoundingClientRect().right + 1)).length);
      expect(clipped).toBe(0);
      await page.getByRole("button", { name: lang === "en" ? "Recent changes" : "การเปลี่ยนแปลงล่าสุด" }).click();
      await expect(page.getByRole("heading", { name: lang === "en" ? "Recent changes" : "การเปลี่ยนแปลงล่าสุด" })).toBeVisible();
      expect(await overflow(page)).toBe(0);
    });
  }

  // WCAG contrast of every line of text in every card, light and dark. The colours are resolved through a canvas, so
  // whatever colour space the theme uses reads as sRGB, and each ancestor's opacity and background counts.
  const lowContrast = (page: Page) => page.evaluate(() => {
    const ctx = document.createElement("canvas").getContext("2d", { willReadFrequently: true })!;
    const rgba = (color: string): [number, number, number, number] => {
      ctx.clearRect(0, 0, 1, 1);
      ctx.fillStyle = "#000";
      ctx.fillStyle = color;
      ctx.fillRect(0, 0, 1, 1);
      const [r, g, b, a] = ctx.getImageData(0, 0, 1, 1).data;
      return [r, g, b, a / 255];
    };
    const over = (top: number[], alpha: number, under: number[]) => top.slice(0, 3).map((c, i) => c * alpha + under[i] * (1 - alpha));
    const luminance = ([r, g, b]: number[]) => {
      const f = (v: number) => { const c = v / 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
      return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
    };
    const bad: string[] = [];
    for (const card of document.querySelectorAll<HTMLElement>('[role="group"][data-state]')) {
      const walker = document.createTreeWalker(card, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const el = node.parentElement!;
        if (!node.textContent?.trim() || el.offsetParent === null || el.closest("button:disabled, [disabled]")) continue;
        const chain: HTMLElement[] = [];
        for (let up: HTMLElement | null = el; up; up = up.parentElement) chain.unshift(up);
        let background = [255, 255, 255];
        let opacity = 1;
        for (const layer of chain) {
          const style = getComputedStyle(layer);
          opacity *= Number(style.opacity);
          const [r, g, b, a] = rgba(style.backgroundColor);
          if (a > 0) background = over([r, g, b], a, background);
        }
        const [r, g, b, a] = rgba(getComputedStyle(el).color);
        const text = over([r, g, b], a * opacity, background);
        const [light, dark] = [luminance(text), luminance(background)].sort((x, y) => y - x);
        const ratio = (light + 0.05) / (dark + 0.05);
        if (ratio < 4.5) bad.push(`${card.dataset.state}: "${node.textContent.trim().slice(0, 40)}" ${ratio.toFixed(2)}:1`);
      }
    }
    return bad;
  });

  for (const scheme of ["light", "dark"] as const) {
    test(`every line of text on every card has at least 4.5:1 contrast, and no finished card is faded (${scheme})`, async ({ page }) => {
      await open(page, "?scenario=states");
      // No transitions, so a colour read right after the theme switch is its final one.
      await page.addStyleTag({ content: "*, *::before, *::after { transition: none !important; }" });
      await page.evaluate((mode) => document.documentElement.classList.toggle("dark", mode === "dark"), scheme);
      expect(await lowContrast(page)).toEqual([]);
      // A finished card shows it by its border and icon: nothing on it (or above it) is made see-through.
      const faded = await page.evaluate(() => [...document.querySelectorAll<HTMLElement>('[role="group"][data-state]')].flatMap((card) => {
        const found: string[] = [];
        for (let el: HTMLElement | null = card; el && el !== document.body; el = el.parentElement) if (Number(getComputedStyle(el).opacity) < 1) found.push(`${card.dataset.state}: ancestor ${el.tagName}`);
        for (const el of card.querySelectorAll<HTMLElement>("p, h3, dt, dd, span:not([aria-hidden])")) if (Number(getComputedStyle(el).opacity) < 1) found.push(`${card.dataset.state}: ${el.textContent?.trim().slice(0, 30)}`);
        return found;
      }));
      expect(faded).toEqual([]);
    });
  }

  /** Every visible control on the page (or in the open sheet) shorter than 40 px. */
  const shortControls = (page: Page, scope = "body") => page.evaluate((selector) =>
    // The dialog's own X is the shared component's (44 px on any touch screen via pointer-coarse), so it is left out.
    [...document.querySelectorAll<HTMLElement>(`${selector} button:not([data-slot="dialog-close"]), ${selector} a`)]
      .filter((el) => el.offsetParent !== null && el.getBoundingClientRect().height < 39.5)
      .map((el) => el.getAttribute("aria-label") ?? el.textContent?.trim()), scope);

  test("every control is at least 40 px tall on a phone: cards, Recent changes, an opened change and the Tasks sheet", async ({ page }) => {
    await open(page, "?scenario=states");
    expect(await shortControls(page, "main")).toEqual([]);
    await page.getByRole("button", { name: "Recent changes" }).click();
    expect(await shortControls(page, "main")).toEqual([]);
    // "Show the undo" has a full touch target without making its row any taller than a plain one.
    const heights = await page.evaluate(() => {
      const row = (selector: string) => document.querySelector<HTMLElement>(selector)?.getBoundingClientRect().height ?? 0;
      const plain = [...document.querySelectorAll<HTMLElement>("section[aria-labelledby='ask-ai-recent-title'] li")].find((li) => !li.querySelector("button") && li.textContent?.includes("Expired"));
      return { undone: row("li[data-change='fx-undone']"), plain: plain?.getBoundingClientRect().height ?? 0 };
    });
    expect(heights.plain).toBeGreaterThan(0);
    expect(Math.abs(heights.undone - heights.plain)).toBeLessThanOrEqual(2);
    // "Show the undo" and its Back button.
    await page.getByRole("button", { name: "Show the undo" }).click();
    await expect(page.getByRole("button", { name: "Back" })).toBeVisible();
    expect(await shortControls(page, "main")).toEqual([]);
    await page.getByRole("button", { name: "Back" }).click();
    await expect(page.getByRole("button", { name: "Show the undo" })).toBeFocused();
    // The Tasks sheet: the list, then a task's form with its back arrow.
    await page.getByRole("button", { name: "Tasks", exact: true }).click();
    expect(await shortControls(page, "[role=dialog]")).toEqual([]);
    await page.getByRole("button", { name: /Resume waiting email/ }).click();
    expect(await shortControls(page, "[role=dialog]")).toEqual([]);
  });

  for (const [lang, width] of [["en", 390], ["th", 390], ["en", 320], ["th", 320]] as const) {
    test(`Recent changes rows with the longest dates and a long owner name keep every control on one line (${lang}, ${width} px)`, async ({ page }) => {
      await page.setViewportSize({ width, height: 844 });
      await open(page, `?scenario=long&lang=${lang}`);
      await page.getByRole("button", { name: lang === "en" ? "Recent changes" : "การเปลี่ยนแปลงล่าสุด" }).click();
      const rows = page.locator("section[aria-labelledby='ask-ai-recent-title'] li");
      expect(await rows.count()).toBeGreaterThanOrEqual(5);
      const report = await page.evaluate(() => {
        const list = document.querySelector("section[aria-labelledby='ask-ai-recent-title']")!;
        const problems: string[] = [];
        for (const li of list.querySelectorAll<HTMLElement>("li")) {
          const box = li.getBoundingClientRect();
          for (const el of li.querySelectorAll<HTMLElement>("button, span.rounded-full")) {
            const r = el.getBoundingClientRect();
            const label = el.getAttribute("aria-label") ?? el.textContent?.trim() ?? "";
            // One line: no taller than a 40 px control (a badge: its own one-line height).
            if (el.tagName === "BUTTON" && (r.height < 39.5 || r.height > 44)) problems.push(`${label} is ${Math.round(r.height)} px tall`);
            if (el.tagName !== "BUTTON" && r.height > 28) problems.push(`${label} wrapped (${Math.round(r.height)} px)`);
            if (r.right > box.right + 0.5 || r.left < box.left - 0.5) problems.push(`${label} leaves its row`);
          }
        }
        return problems;
      });
      expect(report).toEqual([]);
      expect(await overflow(page)).toBe(0);
      await expect(page.getByText(lang === "en" ? "Yesterday 23:48" : "เมื่อวาน 23:48").first()).toBeVisible();
    });
  }

  // Linux and Android phones draw Thai wider than macOS does. Spacing the letters out stands in for that font, so the page
  // is checked against the widest Thai a phone may use, on any machine that runs the suite.
  test("a 320 px screen with wide Thai letters still has no sideways scroll, and every control keeps one line", async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 844 });
    await open(page, "?scenario=long&lang=th");
    await page.addStyleTag({ content: "* { letter-spacing: 0.3em !important; }" });
    expect(await overflow(page)).toBe(0);
    expect(await shortControls(page, "main")).toEqual([]);
    await page.getByRole("button", { name: "การเปลี่ยนแปลงล่าสุด" }).click();
    expect(await overflow(page)).toBe(0);
    expect(await shortControls(page, "main")).toEqual([]);
  });

  test("the Tasks menu is a bottom sheet that fits the screen", async ({ page }) => {
    await open(page);
    await page.getByRole("button", { name: "Tasks" }).first().click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();
    const box = (await dialog.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(PHONE.width);
    expect(box.y + box.height).toBeLessThanOrEqual(PHONE.height);
    expect(await overflow(page)).toBe(0);
  });
});

test.describe("keyboard and focus", () => {
  test.use({ viewport: { width: 1180, height: 820 } });

  test("Escape closes the Tasks sheet and focus returns to the button that opened it", async ({ page }) => {
    await open(page);
    const tasks = page.getByRole("button", { name: "Tasks", exact: true });
    await tasks.focus();
    await page.keyboard.press("Enter");
    await expect(page.getByRole("dialog", { name: "Tasks" })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(tasks).toBeFocused();
  });

  test("a new card takes focus, and Confirm then Undo work from the keyboard alone", async ({ page }) => {
    await open(page, "?undo=1");
    await page.getByRole("button", { name: "Tasks", exact: true }).focus();
    await page.keyboard.press("Enter");
    await page.getByRole("button", { name: /Resume waiting email/ }).focus();
    await page.keyboard.press("Enter");
    await expect(page.getByRole("dialog")).toContainText("restarts inbound emails");
    await page.getByRole("button", { name: "Prepare card" }).focus();
    await page.keyboard.press("Enter");

    // The new card holds focus; Tab reaches Edit, Cancel, then Confirm.
    const card = page.getByRole("group", { name: "Resume waiting email", exact: true });
    await expect(card).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(page.getByRole("button", { name: "Edit" })).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(page.getByRole("button", { name: "Cancel", exact: true })).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(page.getByRole("button", { name: "Confirm", exact: true })).toBeFocused();
    await page.keyboard.press("Enter");

    // The buttons give way to a focused receipt.
    const receipt = card.getByRole("status").filter({ hasText: "Confirmed" });
    await expect(receipt).toBeFocused();
    await expect(receipt).toHaveText(/Confirmed \d\d:\d\d by you/);

    // Undo prepares an undo card, which takes focus; Confirm undo marks the original undone.
    await page.getByRole("button", { name: "Undo", exact: true }).first().focus();
    await page.keyboard.press("Enter");
    const undoCard = page.getByRole("group", { name: /^Undo · Resume waiting email/ });
    await expect(undoCard).toBeFocused();
    await page.keyboard.press("Tab");
    await page.keyboard.press("Tab");
    await expect(undoCard.getByRole("button", { name: "Confirm undo" })).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page.locator('[data-state="undone"]')).toHaveCount(1);
  });

  test("Cancel with a reason keeps the reason on the card", async ({ page }) => {
    await open(page);
    await page.getByRole("button", { name: "Open Tasks" }).click();
    await page.getByRole("button", { name: /Resume waiting email/ }).click();
    await page.getByRole("button", { name: "Prepare card" }).click();
    const card = page.getByRole("group", { name: "Resume waiting email", exact: true });
    await card.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(card.getByLabel("Reason (optional)")).toBeFocused();
    await page.keyboard.type("wrong day");
    await card.getByRole("button", { name: "Confirm cancel" }).click();
    await expect(card).toContainText("Reason: wrong day");
    await expect(card).toContainText("Nothing was run");
  });
});
