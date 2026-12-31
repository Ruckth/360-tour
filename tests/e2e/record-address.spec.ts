import { api } from "../../convex/_generated/api";
import { addDaysIso } from "../../convex/shared/dates";
import { resortTodayIso } from "../../convex/shared/time";
import { branchStorageKeys } from "../../src/components/admin/branch/branch-selection";
import { chooseBranchIfPrompted } from "../support/choose-branch.mjs";
import { signedInBackend } from "./backend";
import { grantAllStockRoles } from "./stock-roles";
import { expect, test } from "./fixtures";

// Every open record has its own address: by link, on refresh, one Back, a new tab, and what the page remembers.
test.setTimeout(120_000);

test("an appointment opens by its link, survives a refresh and closes with one Back", async ({ page }) => {
  const owner = await signedInBackend(page);
  const service = (await owner.query(api.services.admin.listServices, {})).find((row) => row.status === "active" && row.staffIds.length > 0);
  if (!service) throw new Error("The integration seed needs an active service with assigned staff.");
  const staffId = service.staffIds[0];
  const guest = `Linked ${crypto.randomUUID().slice(0, 8)}`;
  let date = addDaysIso(resortTodayIso(), 126);
  let slot;
  for (let offset = 0; offset < 14 && !slot; offset++) {
    date = addDaysIso(date, 1);
    [slot] = await owner.query(api.services.admin.findOpenSlots, { date, staffId, serviceId: service._id });
  }
  if (!slot) throw new Error("No open slot for the linked appointment.");
  const { appointmentId } = await owner.mutation(api.services.commands.createAppointment.createAppointment, {
    serviceId: service._id, staffId, start: slot.start, guestName: guest, guestPhone: "+66812345678",
  });

  // A link with only the id lands on the appointment's own day.
  await page.goto("/admin/staff/roster");
  await chooseBranchIfPrompted(page, page.getByRole("button", { name: "Next week", exact: true }));
  await page.goto(`/admin/staff/calendar?appointment=${appointmentId}`);
  const sheet = page.getByRole("dialog", { name: `Appointment · ${guest}` });
  await expect(sheet).toBeVisible();
  await page.reload();
  await expect(sheet).toBeVisible();
  await page.goBack();
  await expect(sheet).toBeHidden();
  await expect(page).not.toHaveURL(/appointment=/);

  // Opened by a press: one Back closes it and stays on the calendar, the next leaves the page.
  await page.goto("/admin/staff/roster");
  await page.goto(`/admin/staff/calendar?date=${date}`);
  // On a computer a press opens the card beside the day; on a phone, the sheet.
  const card = page.getByRole("region", { name: `Booking of ${guest}` });
  await page.getByRole("button", { name: new RegExp(`^${guest}`) }).first().click();
  await expect(card).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`appointment=${appointmentId}`));
  await page.goBack();
  await expect(card).toBeHidden();
  await expect(page).toHaveURL(new RegExp(`/admin/staff/calendar\\?date=${date}$`));
  await page.goBack();
  await expect(page).toHaveURL(/\/admin\/staff\/roster/);

  // A link to nothing says so, with the calendar behind it.
  await page.goto("/admin/staff/calendar?appointment=jd7000000000000000000000000000zz");
  await expect(page.getByText("This linked appointment is no longer available.", { exact: false })).toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCount(0);
});

test("a product row is a link, the arrows ask about typed work, and / never fires while typing", async ({ page, context }) => {
  const owner = await signedInBackend(page);
  const branch = (await owner.query(api.branches.branches.list)).find((one) => one.key === "koh-samui");
  const access = await owner.query(api.auth.staffAccess.myAccess);
  if (!branch || !access.email) throw new Error("The integration seed needs Koh Samui and a signed-in owner.");
  const branchId = branch._id;
  await grantAllStockRoles(owner, branchId, access.email);
  await page.evaluate(({ storageKey, branchId }) => sessionStorage.setItem(storageKey, branchId), { storageKey: branchStorageKeys(access.email).session, branchId });
  const token = crypto.randomUUID().slice(0, 8);
  for (const label of ["A", "B"]) {
    await owner.mutation(api.commerce.stock.saveProduct, {
      branchId, name: `Address ${token} ${label}`, vatProfile: "standard",
      variants: [{ label: "Bottle", sku: `${token}-${label}`, price: 12000, status: "active" }],
    });
  }
  await page.goto("/admin/stock/products");
  const search = page.getByRole("searchbox", { name: "Search products by name or SKU" });
  await chooseBranchIfPrompted(page, search);
  // The unfiltered list stays until the search settles: a term that matches nothing first proves the filter is on.
  await search.fill("nothing-matches-this");
  await expect(page.getByText("No active products match “nothing-matches-this”.")).toBeVisible();
  await search.fill(token);
  const rows = page.locator('table a[href*="product="]');
  // Both rows are this test's own before their order is read: the unfiltered list shows until the search settles.
  await expect(rows).toHaveText([new RegExp(token), new RegExp(token)]);
  await search.blur();
  await expect(rows.nth(1)).toBeVisible();
  const [first, second] = [await rows.nth(0).innerText(), await rows.nth(1).innerText()];

  await page.keyboard.press("/");
  await expect(search).toBeFocused();

  // Cmd or Ctrl click: the same product in a new tab, this one unchanged.
  const [tab] = await Promise.all([context.waitForEvent("page"), rows.nth(0).click({ modifiers: ["ControlOrMeta"] })]);
  await expect(tab.getByRole("dialog", { name: `Edit ${first}` })).toBeVisible();
  await tab.close();
  await expect(page.getByRole("dialog")).toHaveCount(0);

  await rows.nth(0).click();
  const editor = page.getByRole("dialog", { name: `Edit ${first}` });
  await expect(editor).toBeVisible();
  await expect(page).toHaveURL(/product=/);
  const name = editor.getByRole("textbox", { name: "Product name" }).or(editor.locator("#prod-name")).first();
  await name.fill(`${first} typed`);
  // "[", "]" and "/" are characters while typing.
  await name.press("/");
  await name.press("]");
  await expect(editor).toBeVisible();
  await expect(name).toHaveValue(`${first} typed/]`);
  await editor.getByRole("button", { name: "Next product" }).click();
  const question = page.getByRole("alertdialog", { name: "Discard unsaved changes?" });
  await question.getByRole("button", { name: "Keep editing" }).click();
  await expect(name).toHaveValue(`${first} typed/]`);
  await editor.getByRole("button", { name: "Next product" }).click();
  await question.getByRole("button", { name: "Discard" }).click();
  await expect(page.getByRole("dialog", { name: `Edit ${second}` })).toBeVisible();

  // The next product replaced the entry: one Back closes the editor.
  await page.goBack();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page).not.toHaveURL(/product=/);
});

test("the week and the villa filter are still there after a refresh, and staff sections are links", async ({ page }) => {
  await page.goto("/admin/staff/roster");
  const next = page.getByRole("button", { name: "Next week", exact: true });
  await chooseBranchIfPrompted(page, next);
  await next.click();
  await next.click();
  await expect(page).toHaveURL(/date=\d{4}-\d{2}-\d{2}/);
  const shown = page.url();
  await page.reload();
  await expect(next).toBeVisible();
  expect(page.url()).toBe(shown);
  await expect(page.getByRole("tab", { name: "Services", exact: true })).toHaveAttribute("href", "/admin/staff/services");

  await page.goto("/admin/properties");
  await page.getByRole("searchbox", { name: "Search villa name or slug" }).fill("vil");
  await expect(page).toHaveURL(/q=vil/);
  await page.reload();
  await expect(page.getByRole("searchbox", { name: "Search villa name or slug" })).toHaveValue("vil");
});
