import { expect, test, type Locator, type Page } from "@playwright/test";
import { expectAtMostSentences } from "./helpers/sentence-budget";

/*
 * P7 · Settings and Team, measured on the staff-roles fixture (staff-roles-fixture.tsx).
 * Counting treats each click as one tap: opening a native <select> and picking
 * from it is 2 taps; a filled text field is 1 field; a scroll is a target outside the viewport.
 */
const SIZES = { ipad: { width: 1180, height: 820 }, phone: { width: 390, height: 844 } } as const;

/**
 * Before P7 (measured on ux/integration at 54cc6f3, Marketing › Access, iPad): the Access tab
 * in Marketing's section nav (1; the page is not in the sidebar), the email retyped from Team
 * (1 field), the role select (2), Create invitation (1).
 */
const BEFORE_GRANT_MARKETING = { taps: 4, fields: 1, pageChanges: 1 } as const;

/**
 * Before the Team simplification, measured on the same fixture:
 * People held 8 native selects (2 per person) and 11 controls; on the phone the discount limit
 * started below the fold (1 scroll to reach it, 1 more to reach Save).
 */
const BEFORE_R2 = { selects: 8, phoneLimitScrolls: 2 } as const;

async function open(page: Page, query: string) {
  await page.goto(`/tests/browser/staff-roles.html${query}`);
  await page.locator("[data-fixture-ready]").waitFor();
}

test("compact Team and Branches open above setup tasks", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await open(page, "?view=settings&tab=team&incompleteSetup");
  const invite = page.getByRole("button", { name: "Invite", exact: true });
  await expect(invite).toBeInViewport({ ratio: 1 });
  await expect(page.getByRole("link", { name: "Open checklist" })).toHaveAttribute("href", "/admin/settings");
  await invite.click();
  const inviteForm = page.getByRole("form", { name: "Invite" });
  await inviteForm.getByLabel("Email").fill("a".repeat(63) + "@example.com");
  const phuket = inviteForm.getByRole("checkbox", { name: /PhuketReservationOffice/ });
  await phuket.click();
  await expect(phuket).toBeChecked();
  const send = inviteForm.getByRole("button", { name: "Save invite", exact: true });
  await send.scrollIntoViewIfNeeded();
  await expect(send).toBeInViewport({ ratio: 1 });
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);

  await open(page, "?view=settings&tab=branches&incompleteSetup");
  const add = page.getByRole("button", { name: "Add branch", exact: true });
  await expect(add).toBeInViewport({ ratio: 1 });
  await add.click();
  const create = page.getByRole("button", { name: "Create in Setup", exact: true });
  await create.scrollIntoViewIfNeeded();
  await expect(create).toBeInViewport({ ratio: 1 });
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);

  await open(page, "?view=settings&incompleteSetup");
  await expect(page.getByText("Finish setting up", { exact: true })).toBeVisible();
  // The sign-in row is with what the person who looks after the website does.
  const completed = page.getByTestId("setup-checklist-developer");
  const team = completed.getByRole("link", { name: "Team", exact: true });
  await expect(team).toBeHidden();
  await completed.locator("summary").press("Enter");
  await expect(team).toBeVisible();
  await expect(team).toHaveAttribute("href", "/admin/settings?tab=team");
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
});

/** Counts each action and whether its target needed a scroll first. */
function recorder(page: Page) {
  const counts = { taps: 0, fields: 0, scrolls: 0 };
  async function inView(target: Locator) {
    const box = await target.boundingBox();
    const viewport = page.viewportSize()!;
    if (!box || box.y < 0 || box.y + box.height > viewport.height || box.x + box.width > viewport.width) counts.scrolls += 1;
  }
  return {
    counts,
    async tap(target: Locator) {
      await inView(target);
      counts.taps += 1;
      await target.click();
    },
    async pick(target: Locator, value: string) {
      await inView(target);
      counts.taps += 2;
      await target.click();
      await page.getByRole("option", { name: ({ marketer: "Editor", manager: "Manager", viewer: "Viewer" } as Record<string, string>)[value], exact: true }).click();
    },
  };
}

for (const [size, viewport] of Object.entries(SIZES)) {
  test.describe(`Settings › Team (${size})`, () => {
    test.use({ viewport });

    test("grant Marketing access: Change, then the role (3 taps), no typing, same page", async ({ page }) => {
      await open(page, "?view=settings&tab=team");
      const people = page.getByRole("region", { name: "People" });
      const run = recorder(page);
      await run.tap(people.getByRole("button", { name: "Change roles for Mint" }));
      await run.pick(people.getByRole("combobox", { name: "Marketing role for Mint" }), "marketer");
      await expect(people.getByRole("status")).toHaveText("Invited Mint to Marketing as Editor.");
      expect(JSON.parse((await page.locator("body").getAttribute("data-submission"))!)).toEqual({ expectedGrant: null, email: "mint@auraliscove.co", role: "marketer" });
      const mint = people.getByTestId("team-person").filter({ hasText: "mint@" });
      await expect(mint.getByTestId("team-roles")).toHaveText("Cashier · Marketing Editor");
      await expect(mint).toContainText("Marketing: Invited · expires");
      expect(await page.locator("body").getAttribute("data-navigation")).toBeNull();
      expect(run.counts).toEqual({ taps: 3, fields: 0, scrolls: 0 });
      expect(run.counts.taps).toBeLessThan(BEFORE_GRANT_MARKETING.taps);
    });

    test("people show names, roles as text and one Change each; no selects until asked", async ({ page }) => {
      await open(page, "?view=settings&tab=team");
      const people = page.getByRole("region", { name: "People" });
      await expect(people.getByTestId("team-person")).toHaveCount(5);
      await expect(people.getByRole("combobox")).toHaveCount(0);
      expect(BEFORE_R2.selects).toBe(8);
      await expect(people.getByRole("button", { name: /^Change roles for / })).toHaveText(Array(4).fill("Change"));
      const filters = people.getByRole("button", { name: "Search and filter people" });
      await expect(filters).toHaveAttribute("aria-expanded", "false");
      await expect(people.getByRole("searchbox", { name: "Search people" })).toBeHidden();
      await filters.click();
      await expect(people.getByRole("searchbox", { name: "Search people" })).toBeVisible();
      const chips = people.getByRole("group", { name: "Filter people" });
      await expect(chips.getByRole("button", { name: "Pending invites (1)", exact: true })).toBeVisible();
      await filters.click();
      const lek = people.getByTestId("team-person").first().locator("p");
      await expect(lek.nth(0)).toHaveText("Lek");
      await expect(lek.nth(1)).toHaveText("lek@auraliscove.co");
      await people.getByRole("button", { name: "Change roles for Ploy" }).click();
      await expect(people.getByRole("combobox")).toHaveCount(2);
      await expect(people.getByRole("combobox", { name: "Desk role for Ploy" })).toHaveText("Manager");
      await expect(people.getByRole("combobox", { name: "Marketing role for Ploy" })).toHaveText("Viewer");
    });

    test("the discount limit and its Save are on screen at the start, no scroll", async ({ page }) => {
      await open(page, "?view=settings&tab=team");
      const rules = page.getByRole("form", { name: "Rules for all cashiers" });
      const run = recorder(page);
      const limit = rules.getByRole("textbox", { name: "Discount without approval" });
      await expect(limit).toBeInViewport({ ratio: 1 });
      await limit.fill("15");
      await run.tap(rules.getByRole("button", { name: "Save", exact: true }));
      await expect(rules.getByRole("status")).toHaveText("Saved");
      expect(run.counts.scrolls).toBe(0);
      if (size === "phone") expect(run.counts.scrolls).toBeLessThan(BEFORE_R2.phoneLimitScrolls);
    });

    test("cashier rules are named like the actions they gate", async ({ page }) => {
      await open(page, "?view=settings&tab=team");
      const names = await page.getByRole("form", { name: "Rules for all cashiers" }).getByRole("radiogroup").evaluateAll((all) => all.map((el) => el.getAttribute("aria-label")));
      expect(names).toEqual(["Refund permission", "Void permission", "Custom price permission", "Correct payment permission"]);
    });

    test("Team is available from the first settings screen", async ({ page }) => {
      await open(page, "?view=settings");
      if (size === "phone") {
        await page.getByRole("button", { name: "Settings sections: Business", exact: true }).click();
        const picker = page.getByRole("dialog", { name: "Settings sections" });
        await picker.getByRole("searchbox", { name: "Search settings sections" }).fill("Settings Team");
        const team = picker.getByRole("button", { name: "Team", exact: true });
        await expect(team).toBeInViewport({ ratio: 1 });
        expect((await team.boundingBox())?.height).toBeGreaterThanOrEqual(44);
        await team.click();
        await expect(picker).toBeHidden();
        await expect(page.locator("body")).toHaveAttribute("data-navigation", "/admin/settings?tab=team");
        return;
      }
      const team = page.getByRole("tablist", { name: "Settings sections" }).getByRole("tab", { name: "Team" });
      const box = (await team.boundingBox())!;
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(viewport.width);
    });

    test("the cashier rules' Save stays in view while the rules are", async ({ page }) => {
      await open(page, "?view=settings&tab=team");
      const rules = page.getByRole("form", { name: "Rules for all cashiers" });
      await expect(rules.getByTestId("rules-save-bar")).toHaveCount(0);
      await rules.getByRole("textbox", { name: "Discount without approval" }).fill("15");
      // The appearing bar must not cover the field that made the form dirty.
      await expect.poll(async () => {
        const field = (await rules.getByRole("textbox", { name: "Discount without approval" }).boundingBox())!;
        const bar = (await rules.getByTestId("rules-save-bar").boundingBox())!;
        return field.y + field.height <= bar.y;
      }).toBe(true);
      // Scroll so only the first rows of the rules show at the bottom of the screen.
      const scrollTop = await rules.evaluate((el) => Math.max(0, window.scrollY + el.getBoundingClientRect().top - window.innerHeight + 200));
      await page.evaluate((top) => window.scrollTo({ top, behavior: "instant" }), scrollTop);
      // A compact page can already start above this target; it cannot scroll past its top.
      if (scrollTop > 0) expect((await rules.boundingBox())!.y).toBeGreaterThan(viewport.height - 260);
      const bar = (await rules.getByTestId("rules-save-bar").boundingBox())!;
      expect(bar.y + bar.height).toBeLessThanOrEqual(viewport.height + 1);
      await expect(rules.getByRole("button", { name: "Save", exact: true })).toBeInViewport();
    });
  });
}

test.describe("Settings panels", () => {
  test.use({ viewport: SIZES.ipad });

  test("Team panels show at most one sentence", async ({ page }) => {
    await open(page, "?view=settings&tab=team");
    await expectAtMostSentences(page.getByRole("region", { name: "People" }), 1);
    await expectAtMostSentences(page.getByRole("region", { name: "Rules for all cashiers" }), 1);
  });

  for (const [tab, title] of [["business", "Business profile"], ["bookingRules", "Booking rules"], ["ai", "AI assistant"], ["email", "Notifications"]] as const) {
    test(`${title}: visible context, defaults can be saved on Business, history one closed section`, async ({ page }) => {
      await open(page, `?view=settings&tab=${tab}`);
      const panel = page.getByRole("region", { name: title, exact: true });
      // Notifications carries the state of sending, when the messages start and what WhatsApp and LINE still need, besides the sender's note.
      // The AI panel also says what happens once the reply limit is reached.
      await expectAtMostSentences(panel, tab === "email" ? 6 : tab === "business" ? 4 : tab === "ai" ? 2 : 1);
      if (tab === "ai") {
        const models = panel.getByRole("region", { name: "AI models" });
        await expect(models).toContainText("gpt-6-luna · OpenAI");
        await expect(models).toContainText("Off: not set up");
        const fastReplies = panel.getByRole("switch", { name: "Fast replies" });
        await expect(fastReplies).not.toBeChecked();
        await expect(fastReplies).toHaveAccessibleDescription("2× OpenAI token rates");
        await fastReplies.press("Space");
        const confirm = page.getByRole("alertdialog", { name: "Turn on fast replies?" });
        await expect(confirm).toContainText("OpenAI charges 2× its standard token rates");
        await confirm.getByRole("button", { name: "Cancel", exact: true }).click();
        await expect(fastReplies).not.toBeChecked();
        await expect(panel.getByRole("img", { name: /Reply limits:.*Total 2,500 guest messages per hour.*Each chat 20 per hour/ })).toBeVisible();
        await expect(panel.getByText("2,500/hr", { exact: true })).toBeVisible();
        await expect(panel.getByText("Default 2,500/hr", { exact: true })).toBeVisible();
        await expect(panel.getByRole("button", { name: "About reply limits" })).toHaveCount(0);
        await expect(fastReplies).toBeFocused();
        const lineLimit = panel.getByRole("textbox", { name: "LINE" });
        await lineLimit.fill("1500");
        await expect(panel.getByText("3,500/hr", { exact: true })).toBeVisible();
        await expect(panel.getByText("Preview · Default 2,500/hr", { exact: true })).toBeVisible();
        await lineLimit.fill("500");
      }
      const save = panel.getByRole("button", { name: "Save", exact: true });
      // Deleted villa history lives on Properties, not under every Settings tab.
      await expect(page.getByText("deleted villas")).toHaveCount(0);
      await expect(save).toHaveCount(0);
      await expect(panel.getByRole("button", { name: "Save defaults", exact: true })).toHaveCount(tab === "business" ? 1 : 0);
      const field = panel.locator("input:not([type=hidden]), textarea").first();
      const value = await field.inputValue();
      await field.fill(`${value}1`);
      await expect(save).toBeEnabled();
      await field.fill(value);
      await expect(save).toHaveCount(0);
      await expect(panel.getByRole("button", { name: "Save defaults", exact: true })).toHaveCount(tab === "business" ? 1 : 0);
      const history = panel.locator("details").filter({ has: page.locator("summary", { hasText: /^History(?: ·|$)/ }) });
      await expect(history).toHaveCount(1);
      await expect(history).not.toHaveAttribute("open", /.*/);
    });
  }

  test("Business defaults save from History without a clean primary bar", async ({ page }) => {
    await open(page, "?view=settings&tab=business");
    const panel = page.getByRole("region", { name: "Business profile" });
    await expect(panel.getByTestId("settings-save-bar")).toHaveCount(0);
    await expect(panel.locator("summary").filter({ hasText: "Using built-in defaults" })).toHaveCount(1);
    await panel.getByRole("button", { name: "Save defaults", exact: true }).click();
    await expect(panel.getByRole("status")).toHaveText("Saved");
    await expect(panel.getByRole("button", { name: "Save defaults", exact: true })).toHaveCount(0);
    await expect(panel.getByTestId("settings-save-bar")).toHaveCount(0);
  });

  test("Business hints open from their ⓘ", async ({ page }) => {
    await open(page, "?view=settings&tab=business");
    const tip = page.getByRole("button", { name: "About cancellation policy" });
    await tip.scrollIntoViewIfNeeded();
    await tip.click();
    await expect(page.getByRole("tooltip")).toHaveText("Guests read this on the website and hear it from the AI concierge. Leave blank to not mention a policy.");
  });

  test("Channels explains an unchecked setup in two plain sentences, with service hints behind info", async ({ page }) => {
    await open(page, "?view=settings&tab=channels");
    await expect(page.getByRole("region", { name: "Messaging channels" })).toBeVisible();
    await expect(page.getByRole("heading", { name: /iCal/ })).toHaveCount(0);
    const channels = page.getByRole("region", { name: "Messaging channels", exact: true });
    await expect(channels.getByText("Couldn't check channel setup. Recent message activity is still shown.", { exact: true })).toBeVisible();
    await expectAtMostSentences(channels, 2);
    await expectAtMostSentences(page.getByRole("region", { name: "Backend services", exact: true }), 1);
  });

  test("a manager's read-only banner is the page's one sentence", async ({ page }) => {
    await open(page, "?view=settings&role=manager&tab=business");
    await expect(page.getByTestId("read-only-banner")).toBeVisible();
    await expectAtMostSentences(page.getByRole("region", { name: "Business profile" }), 3);
  });
});

test("phone picker guards drafts and hides owner-only sections from managers", async ({ page }) => {
  await page.setViewportSize(SIZES.phone);
  await open(page, "?view=settings&tab=business");
  const draft = page.getByRole("textbox", { name: "Business name", exact: true });
  await draft.fill("Unfinished business name");
  await page.getByRole("button", { name: "Settings sections: Business", exact: true }).click();
  const picker = page.getByRole("dialog", { name: "Settings sections" });
  await picker.getByRole("button", { name: "Team", exact: true }).click();
  const discard = page.getByRole("alertdialog", { name: "Discard unsaved changes?" });
  await discard.getByRole("button", { name: "Keep editing" }).click();
  await expect(picker).toBeVisible();
  await picker.getByRole("button", { name: "Close", exact: true }).click();
  await expect(draft).toHaveValue("Unfinished business name");
  await page.getByRole("button", { name: "Discard", exact: true }).click();

  await open(page, "?view=settings&role=manager&tab=business");
  await page.getByRole("button", { name: "Settings sections: Business", exact: true }).click();
  await expect(picker.getByRole("button", { name: "Team", exact: true })).toHaveCount(0);
  await expect(picker.getByRole("button", { name: "Branches", exact: true })).toHaveCount(0);
  await expect(picker.getByRole("button", { name: "Booking rules", exact: true })).toBeVisible();
});

for (const [device, size] of Object.entries(SIZES)) {
  test(`Massages: beds and the two choices are set by thumb and discarded again on the ${device}`, async ({ page }) => {
    await page.setViewportSize(size);
    await open(page, "?view=settings&tab=bookingRules");
    const beds = page.getByRole("group", { name: "Beds", exact: true });
    await expect(beds).toContainText("No limit");
    await beds.getByRole("button", { name: "One bed more" }).click();
    await beds.getByRole("button", { name: "One bed more" }).click();
    await expect(beds).not.toContainText("No limit", { useInnerText: true });
    await page.getByRole("radio", { name: /^Don’t allow/ }).check();
    await page.getByRole("radio", { name: /^Fill gaps/ }).check();
    for (const label of await page.locator("label").filter({ has: page.getByRole("radio") }).all()) expect((await label.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await page.getByTestId("settings-save-bar").getByRole("button", { name: "Discard" }).click();
    await expect(beds).toContainText("No limit");
    // Beds that are not counted are never full: nothing to choose.
    await expect(page.getByRole("radio", { name: /^Warn only/ })).toHaveCount(0);
    await expect(page.getByRole("radio", { name: /^Soonest/ })).toBeChecked();
  });
}

test.describe("Round 1 settings drafts", () => {
  test.use({ viewport: SIZES.ipad });

  test("tab changes keep drafts until discarded and unload is guarded", async ({ page }) => {
    await open(page, "?view=settings&tab=business");
    const name = page.getByRole("textbox", { name: "Business name", exact: true });
    await name.fill("My unsaved resort");
    expect(await page.evaluate(() => !window.dispatchEvent(new Event("beforeunload", { cancelable: true })))).toBe(true);
    await page.getByRole("tab", { name: "Team", exact: true }).click();
    const dialog = page.getByRole("alertdialog", { name: "Discard unsaved changes?" });
    await dialog.getByRole("button", { name: "Keep editing" }).click();
    await expect(name).toHaveValue("My unsaved resort");
    await expect(page.locator("body")).not.toHaveAttribute("data-navigation");
    await page.getByRole("tab", { name: "Team", exact: true }).click();
    await dialog.getByRole("button", { name: "Discard", exact: true }).click();
    await expect(page.locator("body")).toHaveAttribute("data-navigation", /tab=team/);
  });

  test("Discard resets fields and success stays visible without a clean save bar", async ({ page }) => {
    await open(page, "?view=settings&tab=business");
    const name = page.getByRole("textbox", { name: "Business name", exact: true });
    const original = await name.inputValue();
    await name.fill("Changed name");
    await expect(page.getByRole("status")).toHaveText("Unsaved changes");
    await page.getByRole("button", { name: "Discard", exact: true }).click();
    await expect(name).toHaveValue(original);
    expect(await page.evaluate(() => !window.dispatchEvent(new Event("beforeunload", { cancelable: true })))).toBe(false);
    await name.fill("Saved name");
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect(page.getByTestId("settings-save-bar")).toHaveCount(0);
    await expect(page.getByRole("status").filter({ hasText: "Saved" })).toHaveText("Saved");
    await expect(page.getByRole("status").filter({ hasText: "Saved" })).toBeInViewport();
    await expect(page.getByRole("status").filter({ hasText: "Saved" })).toHaveCount(0, { timeout: 5000 });
  });

  test("no currency or time zone box, and required times use structured pickers", async ({ page }) => {
    await open(page, "?view=settings&tab=business");
    await expect(page.getByText("Prices are in ฿; dates and times are Bangkok time.", { exact: false })).toBeVisible();
    await expect(page.getByRole("combobox", { name: "Currency" })).toHaveCount(0);
    await expect(page.getByRole("combobox", { name: "Time zone" })).toHaveCount(0);
    const checkIn = page.getByRole("button", { name: /^Check-in time,/ });
    await checkIn.click();
    await page.getByRole("combobox", { name: "Check-in time hour" }).click();
    await page.getByRole("option", { name: "15", exact: true }).click();
    await page.getByRole("combobox", { name: "Check-in time minute" }).click();
    await page.getByRole("option", { name: "30", exact: true }).click();
    await expect(checkIn).toHaveAccessibleName("Check-in time, 15:30");
    await expect(page.getByRole("button", { name: /Clear check-/ })).toHaveCount(0);
  });

  test("rules draft uses the same tab guard and Discard restores the approval requirements", async ({ page }) => {
    await open(page, "?view=settings&tab=team");
    const rule = page.getByRole("radiogroup", { name: "Refund permission", exact: true });
    await rule.getByRole("radio", { name: "Any cashier", exact: true }).click();
    await page.getByRole("tab", { name: "Business", exact: true }).click();
    await page.getByRole("alertdialog").getByRole("button", { name: "Keep editing" }).click();
    await expect(rule.getByRole("radio", { name: "Any cashier", exact: true })).toHaveAttribute("aria-checked", "true");
    await page.getByRole("button", { name: "Discard", exact: true }).click();
    await expect(rule.getByRole("radio", { name: "Manager only", exact: true })).toHaveAttribute("aria-checked", "true");
    await expect(page.getByTestId("rules-save-bar")).toHaveCount(0);
  });
});

test("invite drafts guard tab changes and their own Cancel", async ({ page }) => {
  await open(page, "?view=settings&tab=team");
  await page.getByRole("button", { name: "Invite", exact: true }).click();
  const invite = page.getByRole("form", { name: "Invite", exact: true });
  await invite.getByRole("textbox", { name: "Email", exact: true }).fill("draft@example.com");
  await page.getByRole("tab", { name: "Business", exact: true }).click();
  const dialog = page.getByRole("alertdialog", { name: "Discard unsaved changes?" });
  await dialog.getByRole("button", { name: "Keep editing" }).click();
  await expect(invite.getByRole("textbox", { name: "Email", exact: true })).toHaveValue("draft@example.com");
  await invite.getByRole("button", { name: "Cancel", exact: true }).click();
  await dialog.getByRole("button", { name: "Discard", exact: true }).click();
  await expect(invite).toHaveCount(0);
  // The parent guard clears through passive effects after the form unmounts.
  await expect.poll(() => page.evaluate(() => !window.dispatchEvent(new Event("beforeunload", { cancelable: true }))), { timeout: 1000 }).toBe(false);
});

test("Channels explains an unavailable setup check without hiding observed delivery health and retries", async ({ page }) => {
  let setupReady = false;
  await page.route("**/api/admin/config-status", (route) =>
    route.fulfill(!setupReady
      ? { status: 404, contentType: "application/json", body: JSON.stringify({ error: "Request failed (404)" }) }
      : {
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          channels: {
            line: { configured: true, vars: {} },
            whatsapp: { configured: true, vars: {} },
            facebook: { configured: true, vars: {} },
            instagram: { configured: false, vars: { "INSTAGRAM_APP_SECRET or META_APP_SECRET": false } },
          },
        }),
      }),
  );
  await open(page, "?view=settings&tab=channels&channelHealth=states");
  await expect(page.getByText("Couldn't check channel setup. Recent message activity is still shown.", { exact: true })).toBeVisible();
  const technical = page.getByText("Request failed (404)", { exact: true });
  await expect(technical).not.toBeVisible();
  await page.getByRole("region", { name: "Messaging channels", exact: true }).getByText("Technical details", { exact: true }).click();
  await expect(technical).toBeVisible();
  const rows = page.getByRole("region", { name: "Messaging channels", exact: true }).getByRole("listitem");
  await expect(rows.nth(0)).toContainText("Receiving");
  await expect(rows.nth(1)).toContainText("Needs attention");
  await expect(rows.nth(2)).toContainText("Failing");
  await expect(rows.nth(3)).toContainText("Not checked");
  setupReady = true;
  await page.getByRole("button", { name: "Retry", exact: true }).click();
  await expect(page.getByText("Request failed (404)", { exact: true })).toHaveCount(0);
  await expect(rows.nth(3)).toContainText("Not set up");
  // The server's name for what is missing stays folded under Technical details.
  await expect(rows.nth(3).getByText(/INSTAGRAM_APP_SECRET/)).not.toBeVisible();
});

test("Team role saves return focus to Change, final removal moves focus, and expired invites renew", async ({ page }) => {
  await open(page, "?view=settings&tab=team&teamInvite=expired");
  const lek = page.getByTestId("team-person").filter({ hasText: "lek@auraliscove.co" });
  await expect(lek).toContainText("Invite expired");
  await lek.getByRole("button", { name: "Renew invitation for Lek", exact: true }).click();
  await expect(lek.getByRole("status")).toHaveText("Invite renewed for Lek.");
  await expect(lek).not.toContainText("Invite expired");

  const mint = page.getByTestId("team-person").filter({ hasText: "mint@auraliscove.co" });
  const change = mint.getByRole("button", { name: "Change roles for Mint", exact: true });
  await change.click();
  await mint.getByRole("combobox", { name: "Desk role for Mint", exact: true }).click();
  await page.getByRole("option", { name: "Manager", exact: true }).click();
  await expect(mint.getByTestId("team-roles")).toHaveText("Manager");
  await expect(change).toBeFocused();

  await change.click();
  await mint.getByRole("combobox", { name: "Desk role for Mint", exact: true }).click();
  await page.getByRole("option", { name: "None", exact: true }).click();
  const confirm = page.getByRole("alertdialog", { name: "Remove Mint from the desk?", exact: true });
  await confirm.getByRole("button", { name: "Keep access", exact: true }).click();
  await expect(mint.getByTestId("team-roles")).toHaveText("Manager");

  await mint.getByRole("combobox", { name: "Desk role for Mint", exact: true }).click();
  await page.getByRole("option", { name: "None", exact: true }).click();
  await confirm.getByRole("button", { name: "Remove", exact: true }).click();
  await expect(mint).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Change roles for Ploy", exact: true })).toBeFocused();
});

test("with very large text each channel keeps its name whole and its choice beside nothing", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await open(page, "?view=settings&tab=channels");
  await page.addStyleTag({ content: "html { font-size: 200% !important }" });
  const rows = page.getByRole("region", { name: "Messaging channels", exact: true }).getByRole("listitem");
  await expect(rows).toHaveCount(4);
  for (const row of await rows.all()) {
    // One or two lines: never one letter under the other.
    const name = row.getByRole("heading", { level: 3 });
    expect(await name.evaluate((node) => node.getClientRects().length && node.getBoundingClientRect().height / Number.parseFloat(getComputedStyle(node).lineHeight))).toBeLessThanOrEqual(2.1);
    const staff = (await row.getByRole("radio", { name: "Staff only" }).boundingBox())!;
    const info = (await row.getByRole("button", { name: /^About who answers/ }).boundingBox())!;
    expect(staff.x + staff.width <= info.x + 0.5 || staff.y + staff.height <= info.y + 0.5, "the ⓘ covers Staff only").toBe(true);
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0);
});

test("Website settings open with the guest switches and the Google links", async ({ page }) => {
  await open(page, "?view=settings&tab=website");
  await expect(page.getByRole("heading", { name: /Google review/ }).first()).toBeVisible();
});
