import { test as consentTest } from "@playwright/test";
import en from "../../messages/en.json" with { type: "json" };
import th from "../../messages/th.json" with { type: "json" };
import { api } from "../../convex/_generated/api";
import { localBackend, signedInBackend } from "./backend";
import { expect, test } from "./fixtures";

/**
 * Browser acceptance for guest audit rows G19–G36 that depend on real routing, focus or layout.
 * Rule permutations live in the focused Vitest files named in each test.
 */

test.describe("G19 services empty-state reset", () => {
  for (const [prefix, messages] of [["", en], ["/th", th]] as const) {
    test(`one action clears query and category, Back restores them (${prefix || "en"})`, async ({ page }) => {
      await page.setViewportSize({ width: 390, height: 844 });
      await page.goto(`${prefix}/services?category=Wellness&q=no-match-xyz`);
      await expect(page.getByRole("status")).toHaveText(messages.ServiceCatalog.empty);
      await page.getByRole("link", { name: messages.ServiceCatalog.showAll, exact: true }).click();
      await expect(page).toHaveURL(new RegExp(`${prefix}/services$`));
      await expect(page.locator("article").first()).toBeVisible();
      await expect(page.getByRole("textbox", { name: messages.ServiceCatalog.search, exact: true })).toHaveValue("");
      await page.goBack();
      await expect(page).toHaveURL(/category=Wellness&q=no-match-xyz/);
      await expect(page.getByRole("link", { name: messages.ServiceCatalog.showAll, exact: true })).toBeVisible();
    });
  }
});

test.describe("G21 Experiences Contact Concierge", () => {
  test("puts a localized activity and its details within reach at 360px", async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 780 });
    await page.goto("/th/experiences");
    const chef = th.Experiences.items.privateChef;
    const wellness = th.Experiences.items.wellness;
    const chefRow = page.getByRole("button", { name: chef.title, exact: true });
    await expect(chefRow).toBeInViewport({ ratio: 1 });
    expect((await chefRow.boundingBox())?.height).toBeGreaterThanOrEqual(44);
    await chefRow.click();

    const details = page.getByRole("dialog", { name: chef.title, exact: true });
    await expect(details).toBeVisible();
    await expect(details.getByText(chef.description)).toBeVisible();
    await expect(details.getByRole("img", { name: chef.alt })).toBeVisible();
    for (const feature of chef.features) {
      await expect(details.getByText(feature)).toBeVisible();
    }
    const inquiry = details.getByTestId("experience-action-privateChef");
    const href = (await inquiry.getAttribute("href")) ?? "";
    expect(href.startsWith("/th/chat")).toBe(true);
    expect(href.startsWith("mailto:")).toBe(false);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);

    await details.getByRole("button", { name: th.A11y.close }).click();
    await expect(details).toHaveCount(0);
    await expect(chefRow).toBeFocused();
    await page.getByRole("button", { name: wellness.title, exact: true }).click();
    await expect(page.getByRole("dialog", { name: wellness.title, exact: true })).toBeVisible();
    await expect(page.getByRole("dialog")).toHaveCount(1);
  });

  for (const viewport of [{ width: 390, height: 844 }, { width: 1280, height: 900 }]) {
    test(`opens localized chat directly without sending (${viewport.width}px)`, async ({ page }) => {
      await page.setViewportSize(viewport);
      await page.goto("/th/experiences");
      const links = page.getByRole("link", { name: th.Experiences.secondaryCta, exact: true });
      await expect(links.first()).toBeVisible();
      expect(await links.count()).toBeGreaterThanOrEqual(2);
      await links.first().click();
      await expect(page).toHaveURL(/\/th\/chat$/);
      await expect(page.getByPlaceholder(th.Chat.askPlaceholder).first()).toHaveValue("");
      await expect(page.getByTestId("chat-messages").getByText(th.Chat.sent)).toHaveCount(0);
    });
  }
});

function isoDaysFromNow(days: number) {
  const date = new Date();
  date.setDate(date.getDate() + days);
  return [date.getFullYear(), String(date.getMonth() + 1).padStart(2, "0"), String(date.getDate()).padStart(2, "0")].join("-");
}

// Use a fresh consent choice here. The shared guest fixture has already declined.
consentTest.describe("reference booking on phones", () => {
  for (const width of [360, 390, 430]) {
    consentTest(`keeps dates, in-flow consent and sticky payment controls separate at ${width}px`, async ({ page }) => {
      await page.setViewportSize({ width, height: 780 });
      await page.goto(`/booking?checkin=${isoDaysFromNow(128)}&nights=2&unit=garden-suite`);
      const consent = page.getByRole("region", { name: en.Consent.label });
      const actions = page.getByTestId("booking-actions");
      const next = actions.getByRole("button", { name: en.Booking.continue, exact: true });
      const checkIn = page.getByTestId("booking-check-in");
      const checkOut = page.getByTestId("booking-check-out");

      await expect(actions).toHaveCSS("position", "sticky");
      await expect(actions).toContainText(en.Booking.total);
      await expect(next).toBeEnabled();
      await expect(next).toBeInViewport();
      await expect(consent).toHaveCSS("position", "static");
      const [arrival, departure] = await Promise.all([checkIn.boundingBox(), checkOut.boundingBox()]);
      expect(arrival?.y).toBe(departure?.y);
      expect(arrival?.height).toBeGreaterThanOrEqual(44);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);

      await consent.getByRole("button", { name: en.Consent.decline, exact: true }).click();
      await expect(consent).toHaveCount(0);
      await expect(next).toBeFocused();
      await next.click();
      await expect(page.getByRole("button", { name: en.Booking.detailsPay, exact: true })).toHaveAttribute("aria-current", "step");
    });
  }
});

test("G35 step bar shows one current step and a completed mark", async ({ page }) => {
  await page.goto(`/booking?checkin=${isoDaysFromNow(126)}&nights=2&adults=2&children=0&unit=garden-suite`);
  await page.getByRole("button", { name: en.Booking.continue, exact: true }).click();
  const current = page.getByRole("button", { name: en.Booking.detailsPay, exact: true });
  await expect(current).toBeFocused();
  await expect(current).toHaveAttribute("aria-current", "step");
  const done = page.getByRole("button", { name: `${en.Booking.stepCompleted} ${en.Booking.villaDates}`, exact: true });
  await expect(done).toHaveAttribute("data-step-state", "complete");
  await expect(done.locator("svg")).toBeVisible();
  expect(await done.evaluate((node) => getComputedStyle(node).backgroundColor))
    .not.toBe(await current.evaluate((node) => getComputedStyle(node).backgroundColor));
  await expect(page.getByRole("button", { name: en.Booking.continueToPay })).toBeDisabled();
  await done.press("Enter");
  await expect(page.getByRole("button", { name: en.Booking.villaDates, exact: true })).toHaveAttribute("aria-current", "step");
});

test.describe("G36 follow-up chips on a coarse pointer", () => {
  test.use({ viewport: { width: 360, height: 760 }, isMobile: true, hasTouch: true });
  test("each follow-up chip is at least 44 px high and chips do not overlap", async ({ page }) => {
    await page.goto("/th/chat?returnTo=%2Fth");
    expect(await page.evaluate(() => matchMedia("(pointer: coarse)").matches)).toBe(true);
    const messages = page.getByTestId("chat-messages");
    await messages.getByTestId("chat-suggestions").getByRole("button", { name: th.Chat.suggestionGuests }).tap();
    const chips = messages.getByTestId("chat-suggestions").getByRole("button");
    await expect(chips).toHaveCount(2);
    const boxes = [];
    for (const chip of await chips.all()) {
      const box = (await chip.boundingBox())!;
      expect(box.height).toBeGreaterThanOrEqual(44);
      expect(box.x + box.width).toBeLessThanOrEqual(360);
      boxes.push(box);
    }
    const [a, b] = boxes;
    const overlap = a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
    expect(overlap).toBe(false);
  });
});

test("G22 restart asks first; Keep chatting preserves the conversation", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 760 });
  await page.goto("/chat");
  const messages = page.getByTestId("chat-messages");
  // Message bubbles render text in spans; suggestion chips hold bare text.
  const sentBubble = messages.locator("span", { hasText: en.Chat.suggestionGuests });
  await messages.getByTestId("chat-suggestions").getByRole("button", { name: en.Chat.suggestionGuests }).click();
  await expect(sentBubble.first()).toBeVisible();
  await page.getByPlaceholder(en.Chat.askPlaceholder).fill("Unsent follow-up");
  const restart = page.getByRole("button", { name: /Restart chat/i });
  await restart.click();
  const confirm = page.getByRole("alertdialog", { name: en.Chat.restartConfirmTitle });
  await expect(confirm).toBeVisible();
  await expect(confirm.getByRole("button", { name: en.Chat.restartKeep })).toBeFocused();
  await confirm.getByRole("button", { name: en.Chat.restartKeep }).click();
  await expect(confirm).toHaveCount(0);
  await expect(restart).toBeFocused();
  await expect(sentBubble.first()).toBeVisible();
  await expect(page.getByPlaceholder(en.Chat.askPlaceholder)).toHaveValue("Unsent follow-up");

  await restart.click();
  await page.keyboard.press("Escape");
  await expect(confirm).toHaveCount(0);
  await restart.click();
  await page.getByRole("button", { name: en.Chat.restartConfirm, exact: true }).click();
  await expect(sentBubble).toHaveCount(0);
  await expect(page.getByText(en.Chat.initialPrompt)).toBeVisible();
  await expect(page.getByPlaceholder(en.Chat.askPlaceholder)).toHaveValue("");
});

test("G24 switching contact apps keeps each app's draft", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto("/chat");
  await page.getByText(en.Chat.shareContact).click();
  const field = page.getByTestId("contact-app-field");
  const handle = field.getByLabel(en.Chat.contactHandle);
  const pick = async (app: "whatsapp" | "line") => {
    await field.getByLabel(en.Chat.preferredApp).click();
    await page.getByTestId(`contact-app-option-${app}`).click();
  };
  await handle.fill("+66 81 234 5678");
  await pick("line");
  await expect(handle).toHaveValue("");
  await expect(handle).toHaveAttribute("placeholder", en.Chat.linePlaceholder);
  await handle.fill("@auralis-guest");
  await pick("whatsapp");
  await expect(handle).toHaveValue("+66 81 234 5678");
  await pick("line");
  await expect(handle).toHaveValue("@auralis-guest");
});

test("G28 the date picker shows the stay rule and a three-entry key at phone width", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const { bookingRules } = await localBackend().query(api.settings.settings.publicProfile, {});
  await page.goto(`/booking?checkin=${isoDaysFromNow(47)}&nights=2&unit=garden-suite`);
  await page.getByTestId("booking-check-out").click();
  const dialog = page.getByRole("dialog", { name: en.Booking.chooseDates });
  const key = dialog.getByTestId("booking-calendar-key");
  await expect(key.getByRole("listitem")).toHaveText([en.Booking.legendAvailable, en.Booking.legendBooked, en.Booking.legendNotSelectable]);
  await expect(dialog).toHaveAttribute("aria-describedby", (await key.getAttribute("id"))!);
  await expect(key.getByTestId("booking-min-stay")).toHaveCount(bookingRules.minNights > 1 ? 1 : 0);
  const box = (await key.boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(390);
  // The key adds no tab stops: Escape still closes the picker back to its trigger.
  await expect(key.locator("button, a, [tabindex]")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("booking-check-out")).toBeFocused();
});

test("G26 + G27 international phones keep their prefix; the pay step confirms contact and keeps it across Change stay", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`/booking?checkin=${isoDaysFromNow(48)}&nights=2&adults=2&children=0&unit=garden-suite`);
  await page.getByRole("button", { name: en.Booking.continue, exact: true }).click();
  await page.getByLabel(en.Booking.fullName).fill("Test Guest");
  await page.getByLabel(en.Booking.email).fill("guest@example.com");
  const phone = page.getByLabel(en.Booking.phone);
  const country = page.getByTestId("booking-phone-country");
  const next = page.getByRole("button", { name: en.Booking.continueToPay });

  await page.locator("#booking-terms-agree").check();
  await phone.pressSequentially("+91 98765 43210");
  await expect(phone).toHaveValue("+91 98765 43210");
  await expect(country).toHaveText("IN +91");
  await expect(next).toBeEnabled();

  await phone.fill("");
  await phone.pressSequentially("+39 347 123 4567");
  await expect(phone).toHaveValue("+39 347 123 4567");
  await expect(country).toHaveText("IT +39");

  await phone.fill("19876543210");
  await phone.blur();
  await expect(phone).toHaveValue("19876543210");
  await expect(page.getByText(en.Booking.phoneError)).toBeVisible();
  await expect(next).toBeDisabled();

  await phone.fill("+39 06 1234 5678");
  // The number is confirmed exactly as it will be booked, beside Continue to Pay.
  await expect(page.getByTestId("booking-phone-hint")).toHaveText(en.Booking.phoneConfirm.replace("{phone}", "+39 06 1234 5678"));
  await expect(next).toBeEnabled();
  await expect(page).not.toHaveURL(/guest%40example|Test%20Guest|390612345678/);

  await page.getByRole("button", { name: en.Booking.editStay }).click();
  await expect(page.getByRole("button", { name: en.Booking.villaDates, exact: true })).toHaveAttribute("aria-current", "step");
  await page.getByRole("button", { name: en.Booking.continue, exact: true }).click();
  await expect(phone).toHaveValue("+39 06 1234 5678");
  await expect(page.getByLabel(en.Booking.email)).toHaveValue("guest@example.com");
  await expect(page.getByTestId("booking-review-dates")).toContainText("2 nights");
  await expect(next).toHaveCount(1);
});

test.describe("G30 + G31 pay summary and confirmation states", () => {
  async function book(offset: number) {
    const checkIn = isoDaysFromNow(offset);
    const checkOut = isoDaysFromNow(offset + 2);
    const booking = await localBackend().mutation(api.bookings.bookings.create, {
      propertySlug: "garden-suite", checkIn, checkOut, guests: 2,
      guestName: "Completion Guest", guestEmail: `completion-${offset}@example.com`, guestPhone: `+66812345${600 + offset}`, // Unique per test: phone rate limit.
    });
    return { ...booking, checkIn, checkOut };
  }

  test("a valid pay link shows villa, dates and guests above Pay; a wrong token shows none", async ({ page }) => {
    const { bookingId, accessToken } = await book(60);
    await page.setViewportSize({ width: 360, height: 760 });
    await page.goto(`/th/booking/pay?bookingId=${bookingId}&token=${accessToken}`);
    const summary = page.getByTestId("pay-stay-summary");
    await expect(summary.getByTestId("pay-stay-villa")).toHaveText(/Mossbell Garden Suite/);
    await expect(summary.getByTestId("pay-stay-guests")).toHaveText(th.Villa.guests.replace("{count}", "2"));
    const pay = page.getByRole("button", { name: th.Booking.pay, exact: true });
    await expect(pay).toBeDisabled();
    await page.locator("#payment-terms-agree").check();
    await expect(pay).toBeEnabled();
    const summaryBox = (await summary.boundingBox())!;
    const payBox = (await page.getByRole("button", { name: th.Booking.pay, exact: true }).boundingBox())!;
    expect(summaryBox.y).toBeLessThan(payBox.y);
    await expect(page.getByTestId("pay-hold-deadline")).toBeVisible();
    await expect(page.getByTestId("chat-launcher-link")).toHaveCount(0);
    await page.goto(`/th/booking/pay?bookingId=${bookingId}&token=wrong`);
    await expect(page.getByRole("button", { name: th.Booking.pay, exact: true })).toBeDisabled();
    await expect(page.getByTestId("pay-stay-summary")).toHaveCount(0);
  });

  test("a real ranged stay pay link shows the current deposit and terms before Stripe", async ({ page }) => {
    const owner = await signedInBackend(page);
    const slug = `guest-range-${crypto.randomUUID()}`;
    const propertyId = await owner.mutation(api.catalog.adminProperties.create, { name: "Ranged villa", slug });
    const guest = localBackend();
    const offer = { minimum: 300000, maximum: 450000, deposit: 50000, conditions: "ราคาขึ้นอยู่กับการเข้าใช้สระว่ายน้ำ" };
    try {
      await owner.mutation(api.catalog.properties.update, { propertyId, rangedPrice: offer, currency: "THB" });
      await owner.mutation(api.catalog.adminProperties.setStatus, { propertyId, status: "active" });
      const { bookingId, accessToken } = await guest.mutation(api.bookings.bookings.create, {
        propertySlug: slug, checkIn: isoDaysFromNow(62), checkOut: isoDaysFromNow(65), guests: 2,
        guestName: "Range Guest", guestEmail: `${slug}@example.com`, guestPhone: "+66812345692",
      });
      try {
        const href = `/th/booking/pay?bookingId=${bookingId}&token=${accessToken}`;
        await page.goto(href);
        const pay = page.getByRole("button", { name: th.Booking.stayPayDeposit.replace("{amount}", "฿1,500"), exact: true });
        await expect(page.getByText(offer.conditions, { exact: true })).toBeVisible();
        await expect(page.getByText(th.Booking.stayPriceRange.replace("{range}", "฿9,000 – ฿13,500"), { exact: true })).toBeVisible();
        await expect(pay).toBeDisabled();
        await page.locator("#payment-terms-agree").check();
        await expect(pay).toBeEnabled();

        const revised = { ...offer, conditions: "ราคาขึ้นอยู่กับห้องพักและการเข้าใช้สระว่ายน้ำ" };
        await owner.mutation(api.catalog.properties.update, { propertyId, rangedPrice: revised });
        await page.reload();
        await expect(page.getByText(revised.conditions, { exact: true })).toBeVisible();
        await expect(page.getByText(offer.conditions, { exact: true })).toHaveCount(0);
        await expect(pay).toBeDisabled();
      } finally {
        const booking = await owner.query(api.bookings.admin.getForAdmin, { bookingId });
        if (booking) await owner.mutation(api.bookings.commands.cancelStay.cancelStay, { bookingId, expectedRevision: booking.revision, notifyGuest: false });
      }
    } finally {
      await owner.mutation(api.catalog.adminProperties.setStatus, { propertyId, status: "archived" });
    }
  });

  test("an unpaid success link shows progress, then offers Check again without a warning during polling", async ({ page }) => {
    test.setTimeout(90_000);
    const { bookingId, accessToken } = await book(64);
    await page.goto(`/booking/success?bookingId=${bookingId}&token=${accessToken}`);
    const card = page.getByTestId("booking-success");
    await expect(card).toHaveAttribute("data-phase", "verifying");
    await expect(page.getByText(en.Booking.verifyingCopy)).toBeVisible();
    await expect(page.getByText(en.Booking.notConfirmedCopy)).toHaveCount(0);
    await expect(page.getByRole("button", { name: en.Booking.checkAgain })).toHaveCount(0);
    await expect(card).toHaveAttribute("data-phase", "pending", { timeout: 40_000 });
    await page.getByRole("button", { name: en.Booking.checkAgain }).click();
    await expect(card).toHaveAttribute("data-phase", "verifying");
    await expect(page.getByRole("button", { name: en.Booking.checkAgain })).toHaveCount(0);
  });
});
