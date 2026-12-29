import { expect, test } from "@playwright/test";

test("the contact form opens the right keyboard and offers the guest's own details", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/tests/browser/chat-composer.html");
  const email = page.getByRole("textbox", { name: "Email" });
  await page.getByText("Share contact details").click();
  await expect(email).toHaveAttribute("type", "email");
  await expect(email).toHaveAttribute("autocomplete", "email");
  const handle = page.getByTestId("contact-app-field").getByRole("textbox");
  await expect(handle).toHaveAttribute("type", "tel");
  await expect(handle).toHaveAttribute("autocomplete", "tel");
  // A LINE ID is letters.
  await page.getByRole("combobox").click();
  await page.getByTestId("contact-app-option-line").click();
  await expect(handle).not.toHaveAttribute("type", "tel");
  for (const box of [email, handle]) expect(await box.evaluate((el) => parseFloat(getComputedStyle(el).fontSize))).toBeGreaterThanOrEqual(16);
});
