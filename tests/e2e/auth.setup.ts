import { chmod, mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { test as setup } from "@playwright/test";
import { clerk, clerkSetup } from "@clerk/testing/playwright";

setup("initialize Clerk test-tenant bot protection token and owner storageState", async ({ page }) => {
  await clerkSetup({ dotenv: false });

  const statePath = process.env.E2E_OWNER_STATE;
  const email = process.env.E2E_OWNER_EMAIL;
  if (!statePath || !email) return;

  await page.goto("/admin/chats");
  await clerk.signIn({ page, emailAddress: email });
  const subject = await page.evaluate(async () => {
    const token = await window.Clerk?.session?.getToken({ template: "convex" });
    if (!token) throw new Error("Owner Clerk session did not issue a convex token");
    return window.Clerk?.user?.id ?? null;
  });

  await mkdir(path.dirname(statePath), { recursive: true, mode: 0o700 });
  const state = await page.context().storageState();
  await writeFile(statePath, JSON.stringify(state), { mode: 0o600 });
  await chmod(statePath, 0o600);

  if (subject) {
    const metaPath = `${statePath}.meta.json`;
    await writeFile(metaPath, JSON.stringify({ subject }), { mode: 0o600 });
    await chmod(metaPath, 0o600);
  }
});
