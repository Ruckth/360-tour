import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { clerk, clerkSetup } from "@clerk/testing/playwright";
import { expect, test } from "@playwright/test";
import { authStatePath, personas, privateDirectory } from "./personas";

test("save staff persona sessions", async ({ browser, baseURL }) => {
  privateDirectory(); // Refuse to sign anyone in without the runner's private directory.
  await clerkSetup({ dotenv: false });
  await Promise.all(personas.map(async (persona) => {
    const emailAddress = process.env[persona.emailEnv];
    if (!emailAddress) throw new Error(`${persona.emailEnv} is required`);
    const context = await browser.newContext({ baseURL, viewport: { width: 1280, height: 720 }, timezoneId: "Asia/Bangkok" });
    try {
      const page = await context.newPage();
      const landing = persona.role === "cashier" ? "/admin/checkout" : "/admin/today";
      await page.goto(landing);
      await clerk.signIn({ page, emailAddress });
      if (persona.role === "cashier") {
        // This till has exactly one branch grant and Checkout has no branch switcher.
        await expect(page.getByRole("button", { name: "Account menu", exact: true })).toBeVisible();
      } else {
        const chooser = page.getByRole("heading", { name: "Choose a branch to start" });
        const branch = page.locator(":is([data-branch-static], [data-branch-switcher], [data-branch-pill])").filter({ hasText: persona.branch });
        await expect(chooser.or(branch)).toBeVisible();
        if (await chooser.isVisible()) {
          await page.getByRole("listitem").getByRole("button", { name: new RegExp(persona.branch) }).click();
        }
        await expect(branch).toBeVisible();
      }
      const file = authStatePath(persona.id);
      await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
      await writeFile(file, JSON.stringify(await context.storageState()), { mode: 0o600 });
    } finally {
      await context.close();
    }
  }));
});
