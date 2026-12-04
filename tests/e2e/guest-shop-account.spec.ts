import { readFile } from "node:fs/promises";
import { clerk } from "@clerk/testing/playwright";
import { api } from "../../convex/_generated/api";
import { addDaysIso } from "../../convex/shared/dates";
import { resortTodayIso } from "../../convex/shared/time";
import { signedInBackend } from "./backend";
import { expect, test } from "./fixtures";

test("a verified shop guest can connect, open bookings and sign out without exposing staff notes", async ({ page }) => {
  const owner = await signedInBackend(page);
  const email = process.env.E2E_NONSTAFF_EMAIL!;
  const name = "Returning shop guest";
  const existing = await owner.query(api.pos.customers.browseCustomers, {
    query: email, archived: false, paginationOpts: { cursor: null, numItems: 5 },
  });
  if (!existing.page.length) {
    await owner.mutation(api.pos.customers.createCustomer, { name, email, notes: "Private desk-only fixture" });
  }
  const checkIn = addDaysIso(resortTodayIso(), 244);
  const bookingId = await owner.mutation(api.bookings.commands.createBooking.createBooking, {
    propertySlug: "pool-villa", guestName: name, guestEmail: email, guestPhone: "+66800001931",
    guests: 1, checkIn, checkOut: addDaysIso(checkIn, 1), confirmed: false, notifyGuest: false,
  });
  await clerk.signOut({ page });
  try {
    const guest = await signedInBackend(page, "NONSTAFF");
    const account = await guest.query(api.pos.guestAccount.account, {});
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/account");
    if (account.status === "unlinked") {
      expect(account.reason).toBe("not_claimed");
      await page.getByTestId("account-unlinked").getByRole("button").first().click();
    }
    await expect(page.getByTestId("account-overview")).toContainText(name);
    await expect(page.getByText("Private desk-only fixture")).toHaveCount(0);
    const pass = page.getByTestId("pass-card");
    for (const width of [320, 390, 1280]) {
      await page.setViewportSize({ width, height: width === 320 ? 568 : 844 });
      await expect(pass.locator('[data-face="front"]')).toHaveCSS("background-image", /account-pool\.webp/);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      if (width <= 390) await expect(page.getByTestId("overview-bookings")).toBeInViewport({ ratio: 1 });
    }
    await pass.getByRole("button").press("Enter");
    await expect(pass).toHaveAttribute("data-flipped", "true");
    await pass.getByRole("button").press("Enter");
    await expect(pass).toHaveAttribute("data-flipped", "false");
    await page.getByTestId("overview-bookings").click();
    await expect(page.getByTestId("account-bookings")).toBeVisible();
    const list = page.getByTestId("account-bookings");
    await list.locator(`a[href*="${bookingId}"]`).click();
    const actions = page.getByTestId("booking-actions");
    await actions.getByRole("button", { name: "Ask to change dates" }).click();
    const dialog = page.getByRole("dialog");
    await dialog.locator("textarea").fill("Please suggest another week for this stay.");
    await dialog.getByRole("button", { name: "Send request" }).click();
    await expect(actions).toContainText("Request sent");
    await page.reload();
    await expect(actions.getByRole("button", { name: "Ask to change dates" })).toHaveCount(0);
    await actions.getByRole("button", { name: "Cancel booking", exact: true }).click();
    await dialog.getByRole("button", { name: "Cancel booking", exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await expect(page.getByTestId("account-booking-detail")).toContainText(/cancelled/i);
    const detail = await guest.query(api.pos.guestAccount.booking, { key: `stay:${bookingId}` });
    expect(detail?.row.status).toBe("cancelled");

    await page.goto("/account/points");
    await expect(page.getByTestId("points-balance")).toBeVisible();
    await page.getByRole("button", { name: "Earned" }).click();
    await expect(page.getByRole("button", { name: "Earned" })).toHaveAttribute("aria-pressed", "true");
    await page.goto("/account/wallet");
    await expect(page.getByTestId("account-wallet")).toBeVisible();
    await page.goto("/account/settings");
    const preferences = page.getByTestId("preferences-form");
    await preferences.locator("input").first().fill("Vegetarian meals");
    await preferences.getByRole("button", { name: "Save preferences" }).click();
    await expect.poll(async () => (await guest.query(api.pos.guestProfileOptions.mine, {}))?.dietary).toBe("Vegetarian meals");
    await page.reload();
    await expect(preferences.locator("input").first()).toHaveValue("Vegetarian meals");
    const downloadEvent = page.waitForEvent("download");
    await page.getByRole("button", { name: "Download my data" }).click();
    const download = await downloadEvent;
    const json = await readFile((await download.path())!, "utf8");
    expect(JSON.parse(json)).toMatchObject({ profile: { name }, preferences: { dietary: "Vegetarian meals" }, stays: [expect.objectContaining({ status: "cancelled" })] });
    expect(json).not.toContain("Private desk-only fixture");
    await clerk.signOut({ page });
    await page.goBack();
    await expect(page.getByTestId("account-sign-in")).toBeVisible();
    await expect(page.getByText(name)).toHaveCount(0);
  } finally {
    await clerk.signOut({ page }).catch(() => undefined);
  }
});
