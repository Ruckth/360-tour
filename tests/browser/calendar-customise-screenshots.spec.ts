import { test } from "@playwright/test";
import { openDesk } from "./helpers/desk-taps";

// CAPTURE_CALENDAR=1 CAPTURE_LABEL=after bun run test:booking-ui calendar-customise-screenshots --workers=1
// Writes output/calendar-customise/<label>-<state>-<size>.png. States that need the Customise
// popover are skipped on a checkout without it, so the same file captures "before" too.
test.skip(process.env.CAPTURE_CALENDAR !== "1", "Set CAPTURE_CALENDAR=1 to capture the calendar screenshots.");
test.use({ colorScheme: "light", timezoneId: "Asia/Bangkok" });

const label = process.env.CAPTURE_LABEL ?? "after";
const sizes = { phone: { width: 390, height: 844 }, desktop: { width: 1280, height: 800 } };
const states = ["staff", "staff-customise", "staff-by-service", "hotel", "hotel-customise"] as const;

for (const [size, viewport] of Object.entries(sizes)) {
  for (const state of states) {
    test(`${state}-${size}`, async ({ page }) => {
      await page.setViewportSize(viewport);
      await openDesk(page, state.startsWith("staff") ? "?view=staff" : "");
      const customise = page.getByRole("button", { name: "Customise" });
      if (state.endsWith("customise") || state === "staff-by-service") {
        test.skip(!(await customise.count()), "No Customise control on this checkout");
        await customise.click();
        if (state !== "hotel-customise") await page.getByRole("button", { name: "Service", exact: true }).click();
        if (state === "staff-by-service") await page.keyboard.press("Escape");
      }
      await page.mouse.move(0, 0);
      await page.evaluate(() => document.fonts.ready);
      await page.waitForTimeout(400);
      await page.screenshot({ path: `output/calendar-customise/${label}-${state}-${size}.png` });
    });
  }
}
