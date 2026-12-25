import { expect, test, type Page } from "@playwright/test";

/* Settings › Activities and Forms, and filling a form in, on the app's own functions and invented people. */
const open = (path: string, more = "") => `/tests/browser/customer-visit.html?path=${encodeURIComponent(path)}&switches=on${more}`;
const WIDTHS = [390, 768, 1280];

async function noSidewaysScroll(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
}

test.use({ hasTouch: true });

for (const width of WIDTHS) {
  test(`settings fit ${width}px: change an activity and a form`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    await page.goto(open("/admin/customers/settings"));
    await expect(page.getByRole("heading", { name: "Customer settings" })).toBeVisible({ timeout: 20_000 }); // the run's first page loads slowly on a busy machine
    await expect(page.getByRole("group", { name: "Activities" }).getByRole("button", { name: /^Massage/ })).toBeVisible();
    await noSidewaysScroll(page);
    await page.getByRole("textbox", { name: "Quick notes" }).fill("Neck tight\nQuiet please");
    await page.getByRole("button", { name: "Save changes" }).tap();
    await expect(page.getByText("Massage saved")).toBeVisible();
    await expect(page.getByRole("button", { name: "Save changes" })).toHaveCount(0);

    await page.getByRole("navigation", { name: "Settings" }).getByRole("link", { name: "Forms" }).tap();
    await expect(page.getByRole("group", { name: "Forms" }).getByRole("button", { name: /^Before massage/ })).toBeVisible();
    await noSidewaysScroll(page);
    await page.getByRole("button", { name: "New form" }).tap();
    await page.getByLabel("Name").fill(`Skin ${width}`);
    await page.getByRole("button", { name: "Yes or no" }).tap();
    await page.getByLabel("Question 1", { exact: true }).fill("Sunburn today?");
    await page.getByRole("button", { name: "Try it" }).tap();
    await page.getByRole("dialog").getByRole("button", { name: "Check" }).tap();
    await expect(page.getByRole("dialog").getByText("Fill in the marked boxes.")).toBeVisible();
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "Save changes" }).tap();
    await page.getByRole("button", { name: "Save anyway" }).tap();
    await expect(page.getByText(`Skin ${width} saved`)).toBeVisible();
    await noSidewaysScroll(page);
  });

  test(`filling in fits ${width}px: missing boxes, a Yes and one save`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    await page.goto(open("/admin/visit-form?who=Nicha&form=massageq", "&as=frontdesk"));
    const save = page.getByRole("button", { name: "Save", exact: true });
    await expect(save).toBeInViewport({ timeout: 20_000 });
    await save.tap();
    await expect(page.getByText("Fill in the marked boxes.")).toBeVisible();
    await page.getByRole("radio", { name: "Medium" }).tap();
    await page.getByRole("radio", { name: "Coconut" }).tap();
    const pain = page.locator('[data-question="new"]');
    await pain.getByRole("radio", { name: "Yes" }).tap();
    await page.locator('[data-question="care"]').getByRole("radio", { name: "No" }).tap();
    await save.tap();
    await expect(page.getByText("Write a few words.")).toBeVisible();
    await pain.getByRole("textbox").fill("Left shoulder");
    await noSidewaysScroll(page);
    await save.dblclick();
    await expect(page.getByTestId("saved")).toContainText("1 warnings");
  });
}

test("the customer fills it in, in their language, and signs by finger", async ({ page }) => {
  // Chrome's toBlob waits for an idle page. On a busy one that is seconds, so a signature must save without it.
  await page.addInitScript(() => { HTMLCanvasElement.prototype.toBlob = () => {}; });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(open("/admin/visit-form?who=Nicha&form=massagec&handed=1&lang=th", "&as=frontdesk"));
  await expect(page.getByText("ยินยอมก่อนนวด")).toBeVisible();
  await expect(page.getByRole("button", { name: "Cancel" })).toHaveCount(0);
  const save = page.getByRole("button", { name: "บันทึก" });
  await save.tap();
  await expect(page.getByText("กรุณากรอกช่องที่ทำเครื่องหมายไว้")).toBeVisible();
  const pad = page.getByRole("img", { name: "พื้นที่สำหรับเซ็นชื่อ" });
  const box = (await pad.boundingBox())!;
  await page.mouse.move(box.x + 30, box.y + 60);
  await page.mouse.down();
  await page.mouse.move(box.x + 200, box.y + 90, { steps: 8 });
  await page.mouse.up();
  await save.tap();
  await expect(page.getByText("ขอบคุณ")).toBeVisible();
  await noSidewaysScroll(page);
});

test("leaving a half-filled form asks first", async ({ page }) => {
  await page.goto(open("/admin/visit-form?who=Nicha&form=massageq", "&as=frontdesk"));
  await page.getByRole("radio", { name: "Medium" }).tap();
  await page.getByRole("button", { name: "Cancel" }).tap();
  await expect(page.getByRole("alertdialog")).toContainText("Discard unsaved changes?");
  await page.getByRole("button", { name: "Keep editing" }).tap();
  await expect(page.getByRole("radio", { name: "Medium" })).toBeChecked();
});

test("settings stay closed with the page off", async ({ page }) => {
  await page.goto("/tests/browser/customer-visit.html?path=%2Fadmin%2Fcustomers%2Fsettings");
  await expect(page.getByText("This page isn’t here.")).toBeVisible();
});

test("saving a form that warns nobody and is in no activity asks first", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(open("/admin/customers/settings?tab=forms"));
  await page.getByRole("button", { name: "New form" }).tap();
  await page.getByLabel("Name").fill("Sleep");
  await page.getByRole("button", { name: "Short text" }).tap();
  await page.getByLabel("Question 1", { exact: true }).fill("How did you sleep?");
  await page.getByRole("button", { name: "Save changes" }).tap();
  await expect(page.getByRole("alertdialog")).toContainText("No visit will ask for this form");
  await page.getByRole("button", { name: "Keep editing" }).tap();
  await expect(page.getByRole("button", { name: "Save changes" })).toBeVisible();
  // Removing a built-in question offers it back under the same key.
  await page.getByRole("button", { name: "Save changes" }).tap();
  await page.getByRole("button", { name: "Save anyway" }).tap();
  await expect(page.getByText("Sleep saved")).toBeVisible();
  await page.getByRole("group", { name: "Forms" }).getByRole("button", { name: /^Before massage/ }).tap();
  await page.getByRole("button", { name: "Remove Any new pain or injury?" }).tap();
  await page.getByRole("button", { name: "Add back: Any new pain or injury?" }).tap();
  await expect(page.getByLabel("Warning for question 4")).toHaveValue("New pain or injury");
});

test("a form the health card owns says so", async ({ page }) => {
  await page.goto(open("/admin/visit-form?who=Nicha&form=review", "&as=frontdesk"));
  await expect(page.getByText("Open this from the health card.")).toBeVisible();
});

test("same answers under a gentle-only rule, and the warning a No closes is named first", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(open("/admin/visit-form?who=Nicha&form=massageq&history=1"));
  await page.getByRole("button", { name: "Same answers" }).tap();
  await expect(page.getByRole("radio", { name: "Coconut" })).toBeChecked();
  await expect(page.getByRole("radio", { name: "Firm" })).toBeDisabled();
  await expect(page.getByRole("radio", { name: "Firm" })).not.toBeChecked();
  await page.locator('[data-question="care"]').getByRole("radio", { name: "No" }).tap();
  // Health answers aren't kept here, so a warning closes only once every health question is No.
  await expect(page.getByText("Saving closes")).toHaveCount(0);
  await page.locator('[data-question="new"]').getByRole("radio", { name: "No" }).tap();
  await expect(page.getByText("Saving closes the warning: Surgery or pregnancy.")).toBeVisible();
  await page.getByRole("radio", { name: "Gentle" }).tap();
  await page.getByRole("button", { name: "Save", exact: true }).tap();
  await expect(page.getByTestId("saved")).toContainText("0 warnings");
  await noSidewaysScroll(page);
});
