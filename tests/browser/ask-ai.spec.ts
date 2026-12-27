import { expect, test, type Page } from "@playwright/test";

/*
 * Ask AI · the page on in-memory changes (ask-ai-fixture.tsx): the phone layout, focus after a new card, the
 * Tasks sheet's Escape, and Confirm then Undo with the keyboard alone. With chat=1 the AI chat is on: its phone
 * layout, tap targets, the composer above the tab bar, a reply with its card, quick replies and cards outside any chat.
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

  for (const [scheme, scenario] of [["light", "states"], ["dark", "states"], ["light", "redo"], ["dark", "redo"]] as const) {
    test(`every line of text on every card has at least 4.5:1 contrast, and no finished card is faded (${scheme}${scenario === "redo" ? ", after a redo" : ""})`, async ({ page }) => {
      await open(page, `?scenario=${scenario}`);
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

  // A ← B (undo) ← C (redo): A's effect is back, so A must never read "Undone", and Undo stays with the newest change.
  for (const [lang, width] of [["en", 390], ["th", 390], ["en", 320], ["th", 320]] as const) {
    test(`a change put back by a redo reads Put back with Show the redo and no Undo, and fits ${width} px (${lang})`, async ({ page }) => {
      const th = lang === "th";
      await page.setViewportSize({ width, height: 844 });
      await open(page, `?scenario=redo&lang=${lang}`);
      const card = (id: string) => page.locator(`[role="group"][data-change="${id}"]`);
      await expect(card("fx-a")).toHaveAttribute("data-state", "put-back");
      await expect(card("fx-a")).toContainText(th ? "ย้อนกลับแล้ว จากนั้นนำกลับมาด้วยการทำซ้ำ" : "Undone, then put back by a redo");
      await expect(card("fx-a").getByRole("button")).toHaveText([th ? "ดูการทำซ้ำ" : "Show the redo"]);
      // B, the undo the redo reversed, keeps Undone and links the redo; C is the one with the Undo.
      await expect(card("fx-b")).toHaveAttribute("data-state", "undone");
      await expect(card("fx-b").getByRole("button")).toHaveText([th ? "ดูการทำซ้ำ" : "Show the redo"]);
      await expect(card("fx-c")).toContainText(th ? "ทำซ้ำแล้ว · ดึงอีเมลที่รอค้างต่อ" : "Redone · Resume waiting email");
      await expect(card("fx-c").getByRole("button")).toHaveText([th ? "ย้อนกลับ" : "Undo"]);
      expect(await overflow(page)).toBe(0);
      expect(await shortControls(page, "main")).toEqual([]);
      await page.getByRole("button", { name: th ? "การเปลี่ยนแปลงล่าสุด" : "Recent changes" }).click();
      const row = page.locator("section[aria-labelledby='ask-ai-recent-title'] li[data-change='fx-a']");
      await expect(row).toContainText(th ? "นำกลับมาแล้ว" : "Put back");
      await expect(row).not.toContainText(th ? "ย้อนกลับแล้ว" : "Undone");
      await expect(row.getByRole("button")).toHaveText([th ? "ดูการทำซ้ำ" : "Show the redo"]);
      expect(await overflow(page)).toBe(0);
      expect(await shortControls(page, "main")).toEqual([]);
    });
  }

  test("a 320 px screen with wide Thai letters fits the redo chain's cards and its Recent changes row", async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 844 });
    await open(page, "?scenario=redo&lang=th");
    await page.addStyleTag({ content: "* { letter-spacing: 0.3em !important; }" });
    expect(await overflow(page)).toBe(0);
    expect(await shortControls(page, "main")).toEqual([]);
    await page.getByRole("button", { name: "การเปลี่ยนแปลงล่าสุด" }).click();
    expect(await overflow(page)).toBe(0);
    expect(await shortControls(page, "main")).toEqual([]);
  });

  test("undoing the redo makes the change read Undone again, and Show the undo opens that newest undo", async ({ page }) => {
    await open(page, "?scenario=redo");
    await page.locator('[role="group"][data-change="fx-c"]').getByRole("button", { name: "Undo" }).click();
    const undo = page.locator('[role="group"][data-state="approval-requested"]');
    await expect(undo).toContainText("Undo · Resume waiting email");
    const undoId = await undo.getAttribute("data-change");
    await undo.getByRole("button", { name: "Confirm undo" }).click();
    const card = (id: string) => page.locator(`[role="group"][data-change="${id}"]`);
    await expect(card("fx-a")).toHaveAttribute("data-state", "undone");
    await expect(card("fx-a")).toContainText("Undone. Nothing else to do.");
    // B's effect (A taken off) is in place again, put back by that undo.
    await expect(card("fx-b")).toHaveAttribute("data-state", "put-back");
    await expect(card("fx-b")).toContainText("Undone, then put back by an undo");
    await page.getByRole("button", { name: "Recent changes" }).click();
    const row = page.locator("section[aria-labelledby='ask-ai-recent-title'] li[data-change='fx-a']");
    await expect(row).toContainText("Undone");
    const show = row.getByRole("button", { name: "Show the undo" });
    expect(await show.getAttribute("data-opens")).toBe(undoId);
    await show.click();
    await expect(page.getByRole("button", { name: "Back" })).toBeVisible();
    await expect(card(undoId!)).toContainText("Undone · Resume waiting email");
    await page.getByRole("button", { name: "Back" }).click();
    await expect(show).toBeFocused();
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

test.describe("chat on a phone", () => {
  test.use({ viewport: PHONE });

  /** Every visible control in `scope` shorter than 40 px (the dialog's own X is the shared component's, left out). */
  const shortControls = (page: Page, scope = "main") => page.evaluate((selector) =>
    [...document.querySelectorAll<HTMLElement>(`${selector} button:not([data-slot="dialog-close"]), ${selector} a, ${selector} textarea[name="message"]`)]
      .filter((el) => el.offsetParent !== null && el.getBoundingClientRect().height < 39.5)
      .map((el) => el.getAttribute("aria-label") ?? el.textContent?.trim()), scope);

  /** How far the composer's bottom edge reaches past the top of the phone tab bar (0 or less: it sits above it). */
  const composerOverTabBar = (page: Page) => page.evaluate(() => {
    const composer = document.querySelector<HTMLTextAreaElement>("textarea[name=message]")!.closest("form")!.getBoundingClientRect();
    const bar = document.querySelector("[data-fixture-tab-bar]")!.getBoundingClientRect();
    return composer.bottom - bar.top;
  });

  for (const [lang, width] of [["en", 390], ["th", 390], ["en", 320], ["th", 320]] as const) {
    test(`a long chat fits ${width} px, every control is at least 40 px, and the composer sits above the tab bar (${lang})`, async ({ page }) => {
      await page.setViewportSize({ width, height: PHONE.height });
      await open(page, `?chat=1&scenario=conversation&lang=${lang}`);
      await expect(page.locator("textarea[name=message]")).toBeVisible();
      await expect(page.locator('[role="group"][data-state]')).toHaveCount(1);
      expect(await overflow(page)).toBe(0);
      const wide = await page.evaluate(() => [...document.querySelectorAll("main li, main [data-state], main form")]
        .filter((el) => el.getBoundingClientRect().right > document.documentElement.clientWidth + 0.5).length);
      expect(wide).toBe(0);
      // The message box, Send, Tasks, the quick replies, Chats and New chat.
      expect(await shortControls(page)).toEqual([]);
      // The card sits right under the reply that names it.
      const card = await page.evaluate(() => {
        const items = [...document.querySelectorAll("main ol > li")];
        const reply = items.findIndex((li) => li.textContent?.includes("37 waiting emails"));
        return reply >= 0 && items[reply + 1]?.querySelector("[data-state]") !== null;
      });
      expect(card).toBe(true);
      // Pinned above the tab bar while the page scrolls, at the top and at the end.
      expect(await page.evaluate(() => document.documentElement.scrollHeight > window.innerHeight)).toBe(true);
      expect(await composerOverTabBar(page)).toBeLessThanOrEqual(0.5);
      await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
      expect(await composerOverTabBar(page)).toBeLessThanOrEqual(0.5);
      // The Chats list: both chats, full-size rows, inside the screen.
      await page.getByRole("button", { name: lang === "en" ? "Chats" : "รายการแชต" }).click();
      const dialog = page.getByRole("dialog");
      await expect(dialog.locator("li")).toHaveCount(2);
      expect(await shortControls(page, "[role=dialog]")).toEqual([]);
      const box = (await dialog.boundingBox())!;
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(width);
      expect(await overflow(page)).toBe(0);
    });
  }

  test("a starter sends, the reply and its card arrive under it and are read out, and a quick reply keeps the keyboard in the box", async ({ page }) => {
    await open(page, "?chat=1");
    await expect(page.getByRole("button", { name: "Undo my last change" })).toBeVisible();
    expect(await shortControls(page)).toEqual([]);
    await page.getByRole("button", { name: "Resume the emails waiting after maintenance" }).click();
    await expect(page.locator("textarea[name=message]")).toBeFocused();
    await expect(page.locator('[role="status"][aria-label="Ask AI is replying…"]')).toBeVisible();
    const card = page.getByRole("group", { name: "Resume waiting email", exact: true });
    await expect(card).toBeVisible();
    await expect(page.locator('[aria-live="polite"]')).toHaveText("Ask AI: I prepared a card to resume the waiting emails. Check it, then press Confirm. New card: Resume waiting email");
    expect(await composerOverTabBar(page)).toBeLessThanOrEqual(0.5);

    await page.locator("textarea[name=message]").fill("Change the aloe gel SKU to ALOE-NEW");
    await page.keyboard.press("Enter");
    const choice = page.getByRole("button", { name: "Aloe gel 500 ml" });
    await expect(choice).toBeVisible();
    expect(await shortControls(page)).toEqual([]);
    await choice.click();
    await expect(page.locator("textarea[name=message]")).toBeFocused();
    await expect(page.locator("main ol > li").filter({ hasText: "Aloe gel 500 ml" })).toHaveCount(1);
    expect(await overflow(page)).toBe(0);
  });

  test("the words of an answer show while it is written, fit a phone, and give way to the reply", async ({ page }) => {
    await open(page, "?chat=1");
    await page.locator("textarea[name=message]").fill("Resume the waiting emails, slowly");
    await page.keyboard.press("Enter");
    const written = page.locator("main ol > li").last();
    await expect(written).toContainText("The waiting emails are from three guests.");
    await expect(page.locator('[role="status"][aria-label="Ask AI is replying…"]')).toHaveCount(0);
    expect(await overflow(page)).toBe(0);
    expect(await composerOverTabBar(page)).toBeLessThanOrEqual(0.5);
    // Read out once, when it is whole.
    await expect(page.locator('[aria-live="polite"][aria-atomic="true"]')).toHaveText("");

    await page.evaluate(() => (window as unknown as { __finish: () => void }).__finish());
    await expect(page.getByRole("group", { name: "Resume waiting email", exact: true })).toBeVisible();
    await expect(page.getByText("The waiting emails are from three guests.")).toHaveCount(0);
  });

  /** How much of a button hides under the message box (0 or less: all of it shows). */
  const hiddenUnderComposer = async (page: Page, name: string) => {
    const button = (await page.getByRole("button", { name, exact: true }).last().boundingBox())!;
    const composer = (await page.locator("textarea[name=message]").locator("xpath=ancestor::form").boundingBox())!;
    return button.y + button.height - composer.y;
  };

  for (const [device, size] of [["a phone", PHONE], ["a short phone", { width: 390, height: 600 }], ["desktop", { width: 1180, height: 640 }]] as const) {
    test(`a new card and its undo card show their Confirm above the message box on ${device}, with no scrolling`, async ({ page }) => {
      await page.setViewportSize(size);
      await open(page, "?chat=1&undo=1&scenario=conversation");
      await page.locator("textarea[name=message]").fill("Resume the waiting emails please");
      await page.keyboard.press("Enter");
      // The open chat already has a waiting card; the reply brings the second.
      await expect(page.locator("main ol [data-change]")).toHaveCount(2);
      const confirm = page.getByRole("button", { name: "Confirm", exact: true }).last();
      await expect(confirm).toBeInViewport({ ratio: 1 });
      await expect.poll(() => hiddenUnderComposer(page, "Confirm")).toBeLessThanOrEqual(0);
      if (size.width < 768) expect(await composerOverTabBar(page)).toBeLessThanOrEqual(0.5);
      await confirm.click();
      await page.getByRole("button", { name: "Undo", exact: true }).last().click();
      await expect(page.getByRole("button", { name: "Confirm undo", exact: true })).toBeInViewport({ ratio: 1 });
      await expect.poll(() => hiddenUnderComposer(page, "Confirm undo")).toBeLessThanOrEqual(0);
    });

    test(`undoing an older card brings its undo card clear of the message box on ${device}`, async ({ page }) => {
      await page.setViewportSize(size);
      await open(page, "?chat=1&undo=1&scenario=conversation");
      await page.getByRole("button", { name: "Confirm", exact: true }).click();
      await page.getByRole("button", { name: "Undo", exact: true }).first().click();
      await expect(page.getByRole("group", { name: /^Undo · / })).toBeFocused();
      await expect.poll(() => hiddenUnderComposer(page, "Confirm undo")).toBeLessThanOrEqual(0);
      await expect(page.getByRole("button", { name: "Confirm undo", exact: true })).toBeInViewport({ ratio: 1 });
    });
  }

  test("Chats pages older chats, and New chat and the Send button leave the keyboard in the message box", async ({ page }) => {
    await open(page, "?chat=1&scenario=conversation&chats=35");
    const box = page.locator("textarea[name=message]");
    await expect(box).toBeVisible();
    // 37 chats: the first page holds 30, "Show older chats" brings the rest.
    await page.getByRole("button", { name: "Chats" }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog.locator("li")).toHaveCount(30);
    const older = dialog.getByRole("button", { name: "Show older chats" });
    await expect(older).toBeVisible();
    expect(await shortControls(page, "[role=dialog]")).toEqual([]);
    await older.click();
    await expect(dialog.locator("li")).toHaveCount(37);
    await expect(older).toHaveCount(0);
    await dialog.getByRole("button", { name: /Older chat 35/ }).click();
    await expect(page.locator("main ol > li").filter({ hasText: "Older question 35" })).toHaveCount(1);

    // New chat disables itself (this is now a new chat), so the keyboard goes to the message box, not the page.
    await page.getByRole("button", { name: "New chat" }).click();
    await expect(page.getByRole("button", { name: "New chat" })).toBeDisabled();
    await expect(box).toBeFocused();

    // Send disables itself once the box is empty; the keyboard stays in the box, then and after the reply.
    await box.fill("Resume the waiting emails please");
    await page.getByRole("button", { name: "Send" }).click();
    await expect(box).toBeFocused();
    await expect(page.getByRole("group", { name: "Resume waiting email", exact: true })).toBeVisible();
    await expect(box).toBeFocused();
    expect(await overflow(page)).toBe(0);
  });

  // The same wide-Thai stand-in as the card page's 320 px test: the chat column, quick replies, the Chats list with
  // "Show older chats", the starters of a new chat and the pane switch all stay inside a 320 px screen.
  test("a 320 px screen with wide Thai letters fits the chat, its quick replies, the Chats list and the starters", async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 844 });
    await open(page, "?chat=1&scenario=conversation&chats=35&lang=th");
    await page.addStyleTag({ content: "* { letter-spacing: 0.3em !important; }" });
    await expect(page.locator("textarea[name=message]")).toBeVisible();
    await expect(page.getByRole("group", { name: "ตัวเลือกตอบด่วน" })).toBeVisible();
    expect(await overflow(page)).toBe(0);
    expect(await shortControls(page)).toEqual([]);

    await page.getByRole("button", { name: "รายการแชต" }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog.locator("li")).toHaveCount(30);
    await expect(dialog.getByRole("button", { name: "แสดงแชตที่เก่ากว่า" })).toBeVisible();
    expect(await shortControls(page, "[role=dialog]")).toEqual([]);
    const box = (await dialog.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(320);
    // Nothing inside the dialog runs past its own right edge either (the dialog clips, so the page check alone misses it).
    const leaving = await page.evaluate(() => {
      const edge = document.querySelector("[role=dialog]")!.getBoundingClientRect().right;
      return [...document.querySelectorAll<HTMLElement>("[role=dialog] li, [role=dialog] button")]
        .filter((el) => el.offsetParent !== null && el.getBoundingClientRect().right > edge + 0.5)
        .map((el) => el.getAttribute("aria-label") ?? el.textContent?.trim().slice(0, 30));
    });
    expect(leaving).toEqual([]);
    expect(await overflow(page)).toBe(0);
    await page.keyboard.press("Escape");

    await page.getByRole("button", { name: "แชตใหม่" }).click();
    await expect(page.getByRole("button", { name: "ย้อนกลับการเปลี่ยนแปลงล่าสุดของฉัน" })).toBeVisible();
    expect(await overflow(page)).toBe(0);
    expect(await shortControls(page)).toEqual([]);

    await page.getByRole("button", { name: "การเปลี่ยนแปลงล่าสุด", exact: true }).click();
    await expect(page.locator("section[aria-labelledby='ask-ai-recent-title']")).toBeVisible();
    expect(await overflow(page)).toBe(0);
    expect(await shortControls(page)).toEqual([]);
  });

  test("cards made outside any chat stay reachable above the conversation while they wait or run", async ({ page }) => {
    await open(page, "?chat=1&scenario=states");
    const outside = page.getByRole("region", { name: "Not in a chat" });
    await expect(outside).toBeVisible();
    // Two waiting and one running, from the Tasks menu before the chat was on.
    await expect(outside.locator("[data-state]")).toHaveCount(3);
    expect(await overflow(page)).toBe(0);
    expect(await shortControls(page)).toEqual([]);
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

test.describe("marketing tasks", () => {
  test.use({ viewport: PHONE });

  /** Every visible control in `scope` shorter than 40 px (the dialog's own X is the shared component's, left out). */
  const shortControls = (page: Page, scope = "main") => page.evaluate((selector) =>
    [...document.querySelectorAll<HTMLElement>(`${selector} button:not([data-slot="dialog-close"]), ${selector} a, ${selector} label:has(input[type=radio])`)]
      .filter((el) => el.offsetParent !== null && el.getBoundingClientRect().height < 39.5)
      .map((el) => el.getAttribute("aria-label") ?? el.textContent?.trim()), scope);
  const cardStates = (page: Page) => page.locator('[role="group"][data-state]').evaluateAll((cards) => cards.map((card) => (card as HTMLElement).dataset.state));

  const SCENARIOS = [
    { scenario: "mq-coupon-create", title: "Create a coupon", shows: ["SONGKRAN15", "15%", "Villa stays", "15 Apr 2027", "Songkran 2027"], undoLine: "Undo archives it (its code stays reserved), or pauses it if already used" },
    { scenario: "mq-coupon-change", title: "Change a coupon", shows: ["LONGSTAY20", "31 Jan 2027", "2 Mar 2027"], undoLine: "Undo puts it back while nobody has changed it since" },
    { scenario: "mq-ad-spend", title: "Record ad spend", shows: ["Songkran 2027", "฿18,450", "12 Dec 2026", "18 Dec 2026", "Meta ads"], undoLine: "Undo deletes this spend entry" },
    { scenario: "mq-tracking-link", title: "Make a tracking link", shows: ["/instagram-bio-songkran", "Mossbell Pool Villa", "SONGKRAN15"], undoLine: "Undo available for 10 min, until someone opens the link" },
  ] as const;

  for (const { scenario, title, shows, undoLine } of SCENARIOS) {
    test(`${title}: waiting, done and undone cards fit 390 px in light and dark, with 40 px controls`, async ({ page }) => {
      for (const theme of ["light", "dark"]) {
        for (const [state, states] of [["waiting", ["approval-requested"]], ["done", ["output-available"]], ["undone", ["output-available", "undone"]]] as const) {
          await open(page, `?scenario=${scenario}&state=${state}&theme=${theme}`);
          expect(await page.evaluate(() => document.documentElement.classList.contains("dark"))).toBe(theme === "dark");
          expect((await cardStates(page)).sort()).toEqual([...states].sort());
          const card = page.getByRole("group", { name: title, exact: true });
          for (const value of shows) await expect(card).toContainText(value);
          if (state !== "undone") await expect(card).toContainText(undoLine);
          // Copying the link is the point of the task: a done card has the Links list's Copy button on its live link.
          const copy = page.getByRole("button", { name: "Copy /instagram-bio-songkran" });
          await expect(copy).toHaveCount(scenario === "mq-tracking-link" && state === "done" ? 1 : 0);
          // An undo that archived (the coupon's) has no Redo: archived is final.
          if (state === "undone") await expect(page.getByRole("button", { name: "Redo", exact: true })).toHaveCount(scenario === "mq-coupon-create" ? 0 : 1);
          expect(await overflow(page)).toBe(0);
          expect(await shortControls(page)).toEqual([]);
        }
      }
    });
  }

  test("a card whose campaign was archived before Confirm goes stale and says why, in light and dark", async ({ page }) => {
    for (const theme of ["light", "dark"]) {
      await open(page, `?scenario=mq-tracking-link&state=refused-archived&theme=${theme}`);
      const card = page.getByRole("group", { name: "Make a tracking link", exact: true });
      await expect(card).toHaveAttribute("data-state", "stale");
      for (const value of ["Loy Krathong 2026", "Campaign status", "Ended", "This campaign is archived. Choose an open campaign."]) await expect(card).toContainText(value);
      expect(await overflow(page)).toBe(0);
      expect(await shortControls(page)).toEqual([]);
    }
  });

  test("the done tracking link card copies the link's full address", async ({ page, context }) => {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    await open(page, "?scenario=mq-tracking-link&state=done");
    await page.getByRole("button", { name: "Copy /instagram-bio-songkran" }).click();
    await expect(page.getByRole("status").filter({ hasText: "Link copied" })).toHaveCount(1);
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(`${new URL(page.url()).origin}/instagram-bio-songkran`);
  });

  test("Create a coupon from the Tasks menu: the form's request makes the card, Confirm, then Undo archives it", async ({ page }) => {
    await open(page, "?scenario=mq-coupon-create&state=done");
    await page.getByRole("button", { name: "Tasks", exact: true }).click();
    await page.getByRole("button", { name: /Create a coupon/ }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog.getByRole("button", { name: "Prepare card" })).toBeDisabled();
    await dialog.getByLabel("Coupon code").fill("songkran15");
    await dialog.getByRole("button", { name: "15%" }).click();
    await dialog.getByText("Stays and spa", { exact: true }).click();
    await dialog.getByLabel("Last booking day (optional)").fill("2027-04-15");
    await dialog.getByLabel("Campaign (optional)").click();
    await page.getByRole("option", { name: "Songkran 2027" }).click();
    expect(await shortControls(page, "[role=dialog]")).toEqual([]);
    expect(await overflow(page)).toBe(0);
    await dialog.getByRole("button", { name: "Prepare card" }).click();
    expect(await page.evaluate(() => (window as unknown as { __mqPrepared: unknown }).__mqPrepared)).toEqual({
      kind: "create_coupon", args: { code: "SONGKRAN15", discount: 15, unit: "percent", applies_to: "both", last_booking_day: "2027-04-15", campaign_id: "fx-c-songkran" },
    });
    const waiting = page.locator('[role="group"][data-state="approval-requested"]');
    await expect(waiting).toBeFocused();
    await waiting.getByRole("button", { name: "Confirm", exact: true }).click();
    await expect(page.locator('[role="group"][data-state="output-available"]')).toHaveCount(2);
    await page.getByRole("button", { name: "Undo", exact: true }).first().click();
    const undoCard = page.getByRole("group", { name: /^Undo · Create a coupon/ });
    await expect(undoCard).toContainText("Archived");
    await undoCard.getByRole("button", { name: "Confirm undo" }).click();
    await expect(page.locator('[data-state="undone"]')).toHaveCount(1);
    // The coupon is archived for good, so its undo card offers no Redo.
    await expect(undoCard.getByRole("button", { name: "Redo", exact: true })).toHaveCount(0);
  });

  test("Change a coupon offers only that coupon's changes, and Extend is off once its stay dates ended", async ({ page }) => {
    await open(page, "?scenario=mq-coupon-change");
    await page.getByRole("button", { name: "Tasks", exact: true }).click();
    await page.getByRole("button", { name: /Change a coupon/ }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByLabel("Find a coupon").fill("loy");
    await dialog.getByText("LOYKRATHONG").click();
    await expect(dialog.getByRole("radio", { name: "Extend 7 days" })).toBeDisabled();
    await expect(dialog).toContainText("Its stay dates ended, so Extend is off.");
    await dialog.getByLabel("Find a coupon").fill("long");
    await dialog.getByText("LONGSTAY20").click();
    await dialog.getByText("Extend 30 days").click();
    expect(await shortControls(page, "[role=dialog]")).toEqual([]);
    expect(await overflow(page)).toBe(0);
    await dialog.getByRole("button", { name: "Prepare card" }).click();
    expect(await page.evaluate(() => (window as unknown as { __mqPrepared: unknown }).__mqPrepared)).toEqual({
      kind: "change_coupon", args: { coupon_id: "fx-k-longstay", action: "extend", extend_days: 30 },
    });
  });

  test("Record ad spend: a date chip shows its days, Custom opens two dates, and the request carries them", async ({ page }) => {
    await open(page, "?scenario=mq-ad-spend");
    await page.getByRole("button", { name: "Tasks", exact: true }).click();
    await page.getByRole("button", { name: /Record ad spend/ }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByLabel("Campaign", { exact: true }).click();
    await page.getByRole("option", { name: "Songkran 2027" }).click();
    await dialog.getByLabel("Amount (฿)").fill("18,450");
    await expect(dialog).toContainText("12 Dec 2026 – 18 Dec 2026");
    await dialog.getByText("Custom", { exact: true }).click();
    await dialog.getByLabel("From").fill("2026-12-01");
    await dialog.getByLabel("To", { exact: true }).fill("2026-12-07");
    await dialog.getByLabel("Note (optional)").fill("Meta ads");
    expect(await shortControls(page, "[role=dialog]")).toEqual([]);
    expect(await overflow(page)).toBe(0);
    await dialog.getByRole("button", { name: "Prepare card" }).click();
    expect(await page.evaluate(() => (window as unknown as { __mqPrepared: unknown }).__mqPrepared)).toEqual({
      kind: "record_ad_spend", args: { campaign_id: "fx-c-songkran", amount_baht: 18450, range: "custom", from: "2026-12-01", to: "2026-12-07", note: "Meta ads" },
    });
  });

  test("Make a tracking link: the short link follows the name, a hidden villa says it saves a draft", async ({ page }) => {
    await open(page, "?scenario=mq-tracking-link");
    await page.getByRole("button", { name: "Tasks", exact: true }).click();
    await page.getByRole("button", { name: /Make a tracking link/ }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByLabel("Link name").fill("Instagram bio · Songkran");
    await expect(dialog).toContainText("Short link: /instagram-bio-songkran");
    await dialog.getByLabel("Campaign", { exact: true }).click();
    await page.getByRole("option", { name: "Songkran 2027" }).click();
    await dialog.getByText("A villa page", { exact: true }).click();
    await dialog.getByLabel("Which villa").click();
    await page.getByRole("option", { name: "Teak House (not on the website)" }).click();
    await expect(dialog).toContainText("This villa isn’t on the website yet, so the link is saved as a draft.");
    await dialog.getByLabel("Which villa").click();
    await page.getByRole("option", { name: "Mossbell Pool Villa" }).click();
    await dialog.getByLabel("Suggested coupon (optional)").click();
    await page.getByRole("option", { name: "SONGKRAN15" }).click();
    expect(await shortControls(page, "[role=dialog]")).toEqual([]);
    expect(await overflow(page)).toBe(0);
    await dialog.getByRole("button", { name: "Prepare card" }).click();
    expect(await page.evaluate(() => (window as unknown as { __mqPrepared: unknown }).__mqPrepared)).toEqual({
      kind: "make_tracking_link", args: { name: "Instagram bio · Songkran", campaign_id: "fx-c-songkran", opens: "villa", villa_slug: "mossbell", coupon_id: "fx-k-songkran" },
    });
  });

  test("in the chat, a request brings the task's card under the reply (Thai too)", async ({ page }) => {
    for (const lang of ["en", "th"]) {
      await open(page, `?scenario=mq-tracking-link&chat=1&lang=${lang}`);
      await page.locator("textarea[name=message]").fill("Make a link for my Instagram bio for Songkran that opens Mossbell with SONGKRAN15");
      await page.keyboard.press("Enter");
      const card = page.getByRole("group", { name: lang === "en" ? "Make a tracking link" : "สร้างลิงก์ติดตาม", exact: true });
      await expect(card).toBeVisible();
      await expect(card).toContainText("/instagram-bio-songkran");
      expect(await overflow(page)).toBe(0);
    }
  });
});
/*
 * Clear a duplicate SKU (scenario=sku): its cards with long product names and SKUs, its Tasks form (search, then pick the
 * variant that keeps the SKU), and Undo, on a phone at 390 and 320 px in English and Thai.
 */
test.describe("clear a duplicate SKU", () => {
  test.use({ viewport: PHONE });

  /** Every visible control in `scope` shorter than 40 px: buttons, links, the search box and each variant's choice. */
  const shortControls = (page: Page, scope: string) => page.evaluate((selector) =>
    [...document.querySelectorAll<HTMLElement>(`${selector} button:not([data-slot="dialog-close"]), ${selector} a, ${selector} input[type=search], ${selector} label:has(input[type=radio])`)]
      .filter((el) => el.offsetParent !== null && el.getBoundingClientRect().height < 39.5)
      .map((el) => el.getAttribute("aria-label") ?? el.textContent?.trim()), scope);

  for (const [lang, width] of [["en", 390], ["th", 390], ["en", 320], ["th", 320]] as const) {
    test(`its cards and form fit ${width} px with every control at least 40 px (${lang})`, async ({ page }) => {
      const th = lang === "th";
      await page.setViewportSize({ width, height: PHONE.height });
      await open(page, `?scenario=sku&lang=${lang}`);
      const card = (id: string) => page.locator(`[role="group"][data-change="${id}"]`);
      await expect(card("fx-sku-waiting")).toHaveAttribute("data-state", "approval-requested");
      await expect(card("fx-sku-done")).toHaveAttribute("data-state", "output-available");
      await expect(card("fx-sku-undone")).toHaveAttribute("data-state", "undone");
      await expect(card("fx-sku-waiting")).toContainText(th ? "ล้าง SKU ที่ซ้ำกัน" : "Clear a duplicate SKU");
      await expect(card("fx-sku-waiting")).toContainText(th ? "เก็บ SKU ไว้ที่" : "Keeps the SKU");
      await expect(card("fx-sku-done")).toContainText(th ? "SKU ที่ล้างออก" : "SKUs cleared");
      await expect(card("fx-sku-undo")).toContainText(th ? "SKU ที่นำกลับมา" : "SKUs put back");
      expect(await overflow(page)).toBe(0);
      const clipped = await page.evaluate(() => [...document.querySelectorAll("dd *")].filter((el) => el.getBoundingClientRect().right > (el.closest("dd")!.getBoundingClientRect().right + 1)).length);
      expect(clipped).toBe(0);
      expect(await shortControls(page, "main")).toEqual([]);

      await page.getByRole("button", { name: th ? "งาน" : "Tasks", exact: true }).click();
      await page.getByRole("button", { name: th ? /ล้าง SKU ที่ซ้ำกัน/ : /Clear a duplicate SKU/ }).click();
      const dialog = page.getByRole("dialog");
      await dialog.getByRole("searchbox").fill("coconut");
      const radios = dialog.getByRole("radio");
      await expect(radios).toHaveCount(3);
      await expect(dialog.getByRole("button", { name: th ? "สร้างการ์ด" : "Prepare card" })).toBeDisabled();
      await radios.first().check();
      await expect(dialog.getByRole("button", { name: th ? "สร้างการ์ด" : "Prepare card" })).toBeEnabled();
      expect(await overflow(page)).toBe(0);
      expect(await shortControls(page, "[role=dialog]")).toEqual([]);
      const box = (await dialog.boundingBox())!;
      expect(box.x + box.width).toBeLessThanOrEqual(width + 0.5);
      await dialog.getByRole("button", { name: th ? "สร้างการ์ด" : "Prepare card" }).click();
      await expect(dialog).toBeHidden();
      // The form sent the SKU, the chosen keeper and every other variant (the archived one may lose it).
      expect(await page.evaluate(() => (window as unknown as { __skuPrepared?: unknown }).__skuPrepared)).toEqual({
        sku: "COCONUT-OIL-LAVENDER-250ML-GIFT-0042", keep_variant_id: "fx-v-keep", clear_variant_ids: ["fx-v-dup1", "fx-v-dup2"],
      });
      // The new card replaces nothing else, lists both variants losing the SKU, and fits the screen too.
      const waiting = page.locator('[role="group"][data-state="approval-requested"]');
      await expect(waiting).toHaveCount(2);
      const fresh = page.locator('[role="group"][data-state="approval-requested"]:not([data-change="fx-sku-waiting"])');
      await expect(fresh.locator("dt").filter({ hasText: th ? /^ตัวเลือกสินค้า$/ : /^Variant$/ })).toHaveCount(2);
      expect(await overflow(page)).toBe(0);
    });
  }

  test("Undo makes a card that puts the SKUs back, and the change then reads Undone", async ({ page }) => {
    await open(page, "?scenario=sku");
    const card = (id: string) => page.locator(`[role="group"][data-change="${id}"]`);
    await card("fx-sku-done").getByRole("button", { name: "Undo", exact: true }).click();
    const undo = page.locator('[role="group"][data-state="approval-requested"]').filter({ hasText: "Undo · Clear a duplicate SKU" });
    await expect(undo).toHaveCount(1);
    await expect(undo.locator("dd").filter({ hasText: "COCONUT-OIL-LAVENDER-250ML-GIFT-0042" })).toHaveCount(1);
    await undo.getByRole("button", { name: "Confirm undo" }).click();
    await expect(card("fx-sku-done")).toHaveAttribute("data-state", "undone");
    await expect(page.getByText("SKUs put back")).toHaveCount(2);
    expect(await overflow(page)).toBe(0);
  });

  test("a search with no duplicate says so and keeps Prepare card off", async ({ page }) => {
    await open(page, "?scenario=sku");
    await page.getByRole("button", { name: "Tasks", exact: true }).click();
    await page.getByRole("button", { name: /Clear a duplicate SKU/ }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByRole("searchbox").fill("TOWEL-1");
    await expect(dialog.getByText("No duplicate SKU found.")).toBeVisible();
    await expect(dialog.getByRole("button", { name: "Prepare card" })).toBeDisabled();
  });

  test("an archived variant can't keep the SKU: its choice is off and says why, and the others read Will be cleared", async ({ page }) => {
    await open(page, "?scenario=sku");
    await page.getByRole("button", { name: "Tasks", exact: true }).click();
    await page.getByRole("button", { name: /Clear a duplicate SKU/ }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByRole("searchbox").fill("coconut");
    const radios = dialog.getByRole("radio");
    await expect(radios).toHaveCount(3);
    await expect(radios.nth(2)).toBeDisabled();
    await expect(radios.nth(2)).toHaveAccessibleDescription("An archived variant can't keep the SKU.");
    await expect(dialog.getByText("Will be cleared")).toHaveCount(0);
    await radios.first().check();
    // Nothing has run yet: the variants that lose the SKU say what will happen.
    await expect(dialog.getByText("Will be cleared")).toHaveCount(2);
    await expect(dialog.getByText("SKU cleared")).toHaveCount(0);
    await expect(dialog.getByRole("button", { name: "Prepare card" })).toBeEnabled();
  });

  test("while imports wait for the search backfill the form says search is not ready, not an error", async ({ page }) => {
    await open(page, "?scenario=sku");
    await page.getByRole("button", { name: "Tasks", exact: true }).click();
    await page.getByRole("button", { name: /Clear a duplicate SKU/ }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByRole("searchbox").fill("backfill");
    await expect(dialog.getByRole("status")).toHaveText("Product search is still being prepared. Try again later.");
    await expect(dialog.getByRole("radio")).toHaveCount(0);
    await expect(dialog.getByRole("button", { name: "Prepare card" })).toBeDisabled();
  });
});

/**
 * The cost method job (scenario=cost): a high-impact card waiting for the approval reference to be typed, a done change
 * with "Undo until" the last day before it starts, its undo card, one already undone, a redo asking for the reference
 * again, and the Tasks menu's form. The clock is fixed in
 * December 2026 (open()); the change starts at resort midnight on 1 Jan 2027.
 */
test.describe("cost method job", () => {
  /** Every visible control in `scope` shorter than 40 px (the dialog's own X is the shared component's). */
  const costShortControls = (page: Page, scope = "main") => page.evaluate((selector) =>
    [...document.querySelectorAll<HTMLElement>(`${selector} button:not([data-slot="dialog-close"]), ${selector} a, ${selector} input, ${selector} textarea, ${selector} [role="combobox"]`)]
      .filter((el) => el.offsetParent !== null && el.getBoundingClientRect().height < 39.5)
      .map((el) => el.getAttribute("aria-label") ?? el.id ?? el.textContent?.trim()), scope);
  const card = (page: Page, id: string) => page.locator(`[role="group"][data-change="${id}"]`);

  for (const [lang, width] of [["en", 390], ["th", 390], ["en", 320], ["th", 320]] as const) {
    test(`its cards fit ${width} px without sideways scrolling, with the typed field and Undo until its start (${lang})`, async ({ page }) => {
      const th = lang === "th";
      await page.setViewportSize({ width, height: 844 });
      await open(page, `?scenario=cost&lang=${lang}`);
      // Thai at 320 px is also checked with the wide letters some phones draw.
      if (th && width === 320) await page.addStyleTag({ content: "* { letter-spacing: 0.3em !important; }" });
      await expect(card(page, "fx-cost-waiting")).toHaveAttribute("data-state", "approval-requested");
      await expect(card(page, "fx-cost-waiting").getByLabel(th ? "พิมพ์เลขที่หนังสืออนุมัติเพื่อยืนยัน" : "Type to confirm: Approval reference")).toBeVisible();
      await expect(card(page, "fx-cost-waiting")).toContainText(th ? "เริ่มวันที่" : "Starts on");
      await expect(card(page, "fx-cost-waiting")).toContainText(th ? "1 ม.ค. 2570" : "1 Jan 2027");
      await expect(card(page, "fx-cost-done")).toHaveAttribute("data-state", "output-available");
      await expect(card(page, "fx-cost-done")).toContainText(th ? "ย้อนกลับได้ถึง 31 ธ.ค. 2569" : "Undo until 31 Dec 2026");
      await expect(card(page, "fx-cost-undo")).toHaveAttribute("data-state", "approval-requested");
      await expect(card(page, "fx-cost-undo")).toContainText(th ? "ยกเลิกการเปลี่ยนเป็น" : "Cancels the change to");
      await expect(card(page, "fx-cost-undo")).toContainText(th ? "ยังใช้" : "Stays on");
      await expect(card(page, "fx-cost-undone")).toHaveAttribute("data-state", "undone");
      await expect(card(page, "fx-cost-redo").getByLabel(th ? "พิมพ์เลขที่หนังสืออนุมัติเพื่อยืนยัน" : "Type to confirm: Approval reference")).toBeVisible();
      expect(await overflow(page)).toBe(0);
      const clipped = await page.evaluate(() => [...document.querySelectorAll("dd *")].filter((el) => el.getBoundingClientRect().right > (el.closest("dd")!.getBoundingClientRect().right + 1)).length);
      expect(clipped).toBe(0);
      expect(await costShortControls(page)).toEqual([]);
    });
  }

  test("Confirm turns on only once the approval reference is typed, and the done card says until when it can be undone", async ({ page }) => {
    await page.setViewportSize(PHONE);
    await open(page, "?scenario=cost");
    const waiting = card(page, "fx-cost-waiting");
    const confirm = waiting.getByRole("button", { name: "Confirm", exact: true });
    await expect(confirm).toBeDisabled();
    const typed = waiting.getByLabel("Type to confirm: Approval reference");
    await typed.fill("RD 0702/2569-119");
    await expect(confirm).toBeDisabled();
    await typed.fill("  RD 0702/2569-118 ");
    await expect(confirm).toBeEnabled();
    await confirm.click();
    await expect(waiting).toHaveAttribute("data-state", "output-available");
    await expect(waiting).toContainText("Undo until 31 Dec 2026");
    await expect(waiting.getByRole("button", { name: "Undo" })).toBeVisible();
  });

  test("the approval reference is never offered as a hint, and a redo asks for it again", async ({ page }) => {
    await page.setViewportSize(PHONE);
    await open(page, "?scenario=cost");
    expect(await card(page, "fx-cost-waiting").getByLabel("Type to confirm: Approval reference").getAttribute("placeholder")).toBeNull();
    const redo = card(page, "fx-cost-redo");
    const confirm = redo.getByRole("button", { name: "Confirm redo", exact: true });
    await expect(confirm).toBeDisabled();
    await redo.getByLabel("Type to confirm: Approval reference").fill("RD 0702/2569-097");
    await expect(confirm).toBeEnabled();
    await confirm.click();
    await expect(redo).toHaveAttribute("data-state", "output-available");
  });

  for (const lang of ["en", "th"] as const) {
    test(`the Tasks menu offers the job, and its form fits a phone and prepares the high-impact card (${lang})`, async ({ page }) => {
      const th = lang === "th";
      await page.setViewportSize(PHONE);
      await open(page, `?scenario=cost&lang=${lang}`);
      await page.getByRole("button", { name: th ? "งาน" : "Tasks" }).first().click();
      const dialog = page.getByRole("dialog");
      await dialog.getByRole("button", { name: th ? "เปลี่ยนวิธีคิดต้นทุน" : "Change the stock cost method" }).click();
      await expect(dialog.getByText(th ? "ใช้งานนี้หลังกรมสรรพากรอนุมัติการเปลี่ยนแล้วเท่านั้น" : "Use this only after the Revenue Department has approved the change", { exact: false })).toBeVisible();
      const prepare = dialog.getByRole("button", { name: th ? "สร้างการ์ด" : "Prepare card" });
      await expect(prepare).toBeDisabled();
      await dialog.getByRole("combobox", { name: th ? "วิธีใหม่" : "New method" }).click();
      await page.getByRole("option", { name: th ? "ถัวเฉลี่ยถ่วงน้ำหนัก" : "Weighted average" }).click();
      await dialog.getByRole("combobox", { name: th ? "เริ่มวันที่" : "Starts on" }).click();
      // Only months that have not started: the first is next month, shown as its 1st (Thai in the Buddhist year).
      const options = page.getByRole("option");
      await expect(options).toHaveCount(12);
      await expect(options.first()).toHaveText(th ? "1 ม.ค. 2570" : "1 Jan 2027");
      await options.first().click();
      await dialog.getByLabel(th ? "เลขที่หนังสืออนุมัติ" : "Approval reference").fill("RD 0702/2569-200");
      await dialog.getByLabel(th ? "เหตุผล" : "Reason").fill("Approved");
      expect(await overflow(page)).toBe(0);
      expect(await costShortControls(page, '[role="dialog"]')).toEqual([]);
      const box = (await dialog.boundingBox())!;
      expect(box.x + box.width).toBeLessThanOrEqual(PHONE.width);
      await prepare.click();
      await expect(dialog).toBeHidden();
      const fresh = page.locator('[role="group"][data-state="approval-requested"]').filter({ hasText: "RD 0702/2569-200" });
      await expect(fresh.getByLabel(th ? "พิมพ์เลขที่หนังสืออนุมัติเพื่อยืนยัน" : "Type to confirm: Approval reference")).toBeVisible();
    });
  }
});

/*
 * show_how_to in the chat (howto=1). This server has no guide frame (tests/guides plays the real one), so a stub answers
 * the player's messages, or the frame is blocked and the guide shows its steps as text.
 */
test.describe("how-to guides in the chat", () => {
  const STUB = `<!doctype html><title>Stub</title><script>
    const say = (message) => parent.postMessage({ guideStage: true, ...message }, "*");
    addEventListener("message", ({ data }) => {
      if (data.type === "load") say({ type: "ready", run: data.run, ms: 1 });
      if (data.type === "play") { document.body.textContent = data.path + " " + data.index; setTimeout(() => say({ type: "done", run: data.run, index: data.index }), 100); }
    });
    say({ type: "boot", run: 0 });
  </script><body>waiting</body>`;
  const stub = (page: Page) => page.route("**/guide-stage/**", (route) => route.fulfill({ contentType: "text/html", body: STUB }));
  const ask = async (page: Page, words: string) => {
    await page.getByRole("textbox", { name: "Message to Ask AI" }).fill(words);
    await page.keyboard.press("Enter");
  };
  const guides = (page: Page) => page.locator("[data-how-to]");
  /** A line of the chat itself, not of the hidden region that reads it out. */
  const said = (page: Page, words: string) => page.getByRole("list", { name: "Conversation" }).getByText(words);
  const frame = (page: Page) => page.frameLocator("[data-how-to] iframe").locator("body");

  for (const [name, viewport] of [["phone", PHONE], ["computer", { width: 1280, height: 900 }]] as const) {
    test(`a how-to question gets its sentence and a guide that plays from the step asked for (${name})`, async ({ page }) => {
      await page.setViewportSize(viewport);
      await stub(page);
      const scripts: string[] = [];
      page.on("request", (request) => { if (/HowToCard/.test(request.url())) scripts.push(request.url()); });
      await open(page, "?chat=1&howto=1");
      expect(scripts).toEqual([]);
      await page.getByRole("button", { name: "How do I count stock?" }).click();
      // While Ask AI thinks, the guide's files are already on their way.
      await expect(page.locator('iframe[hidden][src$="warm"]')).toHaveCount(1);
      await expect(said(page, "Start a count on the Counts page")).toBeVisible();
      const card = guides(page);
      await expect(card.getByText("Count stock", { exact: true }).first()).toBeVisible();
      expect(scripts.length).toBeGreaterThan(0);
      await expect(card.getByRole("link", { name: "Open Counts" })).toHaveAttribute("href", "/admin/stock/counts");
      // The answer is on screen with the guide under it, not scrolled away.
      await expect(said(page, "Start a count on the Counts page")).toBeInViewport();
      await expect(frame(page)).toHaveText("steps 1");
      expect(await overflow(page)).toBe(0);
      // Share stays shut unless it was asked for.
      await expect(page.getByRole("dialog")).toHaveCount(0);
      // Closing the chat counts the guide as opened, once.
      await page.getByRole("button", { name: "New chat" }).click();
      expect(await page.evaluate(() => (window as unknown as { __used: { guide: string }[] }).__used.map(({ guide }) => guide))).toEqual(["stock.count"]);
    });

    test(`the room for a guide is held while its code loads (${name})`, async ({ page }) => {
      await page.setViewportSize(viewport);
      await stub(page);
      let go = () => {};
      const wait = new Promise<void>((resolve) => { go = resolve; });
      await page.route(/HowToCard/, async (route) => { await wait; await route.continue(); });
      await open(page, "?chat=1&howto=1");
      await ask(page, "How do I count stock?");
      const room = page.locator("[data-how-to-room]");
      await expect(room).toBeVisible();
      const held = (await room.boundingBox())!.height;
      go();
      await expect(frame(page)).toHaveText("steps 1");
      const card = (await guides(page).boundingBox())!.height;
      expect(Math.abs(card - held), `held ${held}, card ${card}`).toBeLessThan(24);
    });
  }

  test("an old chat opens quietly: each guide waits behind its title, and one that is gone leaves its answer", async ({ page }) => {
    await stub(page);
    await open(page, "?chat=1&howto=1&scenario=guides");
    await expect(page.getByRole("button", { name: "Count stock Play" })).toBeVisible();
    await expect(guides(page)).toHaveCount(0);
    // An old chat never opens Share by itself.
    await expect(page.getByRole("dialog")).toHaveCount(0);
    for (const text of ["This guide was here once.", "That page has moved."]) await expect(page.getByText(text)).toBeVisible();
    await expect(page.locator("[data-how-to-page]")).toHaveCount(0);
    const older = page.locator('[data-how-to="stock.write_off"]');
    await page.getByRole("button", { name: "Take broken or lost items out of stock Play" }).press("Enter");
    // The pressed button is gone: the keyboard goes on from the guide.
    await expect(older).toBeFocused();
    // Each guide is a copy of the app: playing another one puts this one away.
    await page.getByRole("button", { name: "Count stock Play" }).click();
    await expect(page.locator('[data-how-to="stock.count"]')).toBeVisible();
    await expect(older).toHaveCount(0);
    await expect(page.locator("[data-how-to] iframe")).toHaveCount(1);
  });

  test("Share opens with the guide when it was asked for, and the big view opens on the same step", async ({ page }) => {
    await stub(page);
    await open(page, "?chat=1&howto=1");
    await ask(page, "Share how to do it with my team");
    const share = page.getByRole("dialog", { name: "Share this guide" });
    await expect(share).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(share).toBeHidden();
    await ask(page, "What if I typed it wrong?");
    await expect(frame(page)).toHaveText("whatIf 0");
    await expect(guides(page)).toHaveCount(1);
    await guides(page).getByRole("button", { name: "Bigger" }).click();
    await expect(page.getByRole("dialog").frameLocator("iframe").locator("body")).toHaveText("whatIf 0");
    await page.keyboard.press("Escape");
    // Played again later, or found again in an old chat, the guide does not open Share a second time.
    await page.getByRole("button", { name: "Count stock Play" }).click();
    await expect(guides(page)).toHaveCount(1);
    await page.waitForTimeout(500);
    await expect(share).toHaveCount(0);
    await page.getByRole("button", { name: "New chat" }).click();
    await page.getByRole("button", { name: "Chats" }).click();
    await page.getByRole("dialog").getByRole("button", { name: /Share how to do it/ }).click();
    await expect(page.getByRole("button", { name: "Count stock Play" })).toHaveCount(2);
    await expect(guides(page)).toHaveCount(0);
    await expect(share).toHaveCount(0);
  });

  test("a Share that can't load says so and leaves the chat alone", async ({ page }) => {
    await stub(page);
    await page.route(/ShareSheet/, (route) => route.abort());
    await open(page, "?chat=1&howto=1");
    await ask(page, "Share how to do it with my team");
    await expect(page.getByRole("alert").filter({ hasText: "That didn’t load." })).toBeVisible();
    await expect(guides(page)).toHaveCount(1);
    await expect(frame(page)).toHaveText("way 0");
  });

  test("without a guide: the answer with the way to the page, or the answer alone", async ({ page }) => {
    await open(page, "?chat=1&howto=1");
    await ask(page, "How do I add a holiday?");
    const way = page.locator("[data-how-to-page]");
    await expect(way).toContainText("Staff bookingsRoster");
    await expect(way.getByRole("link")).toHaveAttribute("href", "/admin/staff/roster");
    await ask(page, "How do I fly to the moon?");
    await expect(said(page, "I can’t help with that here.")).toBeVisible();
    await expect(way).toHaveCount(1);
    await expect(guides(page)).toHaveCount(0);
  });

  test("a frame that never comes leaves the steps as text, and code that can't load says so and a reload brings it", async ({ page }) => {
    await page.route("**/guide-stage/**", (route) => route.abort());
    await page.route(/HowToCard/, (route) => route.abort());
    await open(page, "?chat=1&howto=1");
    await ask(page, "How do I count stock?");
    const failed = page.getByRole("alert").filter({ hasText: "The guide didn’t load." });
    await expect(failed).toBeVisible();
    await expect(said(page, "Start a count on the Counts page")).toBeVisible();
    await expect(page.getByRole("button", { name: "Reload page" })).toBeVisible();
    // This fixture keeps its chats in memory, so the reloaded page is one that has the guide already.
    await page.unroute(/HowToCard/);
    await open(page, "?chat=1&howto=1&scenario=guides");
    await page.getByRole("button", { name: "Count stock Play" }).click();
    await expect(guides(page).getByText("This guide can’t play right now. Here are its steps.").locator("visible=true")).toBeVisible({ timeout: 15_000 });
  });

  test("switched off, a saved guide is only its answer and nothing offers one", async ({ page }) => {
    await open(page, "?chat=1&scenario=guides");
    await expect(page.getByText("Here is how to count.")).toBeVisible();
    await expect(page.locator("iframe, [data-how-to], [data-how-to-page]")).toHaveCount(0);
    await open(page, "?chat=1");
    await expect(page.getByRole("button", { name: "How do I count stock?" })).toHaveCount(0);
  });
});
