import { getFunctionName } from "convex/server";
import { api } from "../../convex/_generated/api";
import { chooseBranchIfPrompted } from "../support/choose-branch.mjs";
import { signedInBackend } from "./backend";
import { expect, test } from "./fixtures";

test("a resort can save and clear its callback promise in the villa editor", async ({ page }) => {
  const owner = await signedInBackend(page);
  const propertyId = await owner.mutation(api.catalog.adminProperties.create, { name: "Callback settings test" });
  try {
    await page.goto(`/admin/properties/${propertyId}?tab=details`);
    // Folded until it is opened.
    const settings = page.locator("details").filter({ has: page.locator("summary", { hasText: "Callback time" }) });
    const open = () => settings.locator("summary").click();
    await chooseBranchIfPrompted(page, settings.locator("summary"));
    await open();
    const hours = settings.getByRole("spinbutton", { name: "Hours" });
    const save = settings.getByRole("button", { name: "Save", exact: true });
    await hours.fill("4");
    await expect(settings.getByText(/within 4 hours/)).toBeVisible();
    await save.click();
    await expect(settings.getByRole("status")).toHaveText("Saved");
    await page.reload();
    await open();
    await expect(hours).toHaveValue("4");
    await hours.fill("");
    await save.click();
    await expect(settings.getByRole("status")).toHaveText("Saved");
    await page.reload();
    await open();
    await expect(hours).toHaveValue("");
    await expect(settings.getByText(/as soon as possible\. Sorry for the inconvenience/)).toBeVisible();
  } finally {
    await owner.mutation(api.catalog.adminProperties.deleteDraft, { propertyId });
  }
});

test("villa deep links survive hard refresh and the direct pricing shortcut preserves the OTA draft", async ({ page }) => {
  test.setTimeout(60_000);
  const owner = await signedInBackend(page);
  const propertyId = await owner.mutation(api.catalog.adminProperties.create, { name: "Property sections test" });
  const basePath = `/admin/properties/${propertyId}`;
  const tab = (name: string) => page.getByRole("tab", { name });
  try {
    await page.goto(`${basePath}?tab=photos`);
    await chooseBranchIfPrompted(page, tab("Photos"));
    await expect(tab("Photos")).toHaveAttribute("aria-selected", "true");
    await expect(page.getByRole("tabpanel", { name: "Photos" })).toBeVisible();
    await page.reload();
    await expect(tab("Photos")).toHaveAttribute("aria-selected", "true");
    // Staff-typed reviews are retired (W9): there is no Reviews tab any more.
    await expect(tab("Reviews")).toHaveCount(0);

    await tab("Calendar sync").click();
    await expect(page).toHaveURL(/[?]tab=calendar$/);
    await page.reload();
    await expect(tab("Calendar sync")).toHaveAttribute("aria-selected", "true");
    await expect(page.getByRole("button", { name: "Add a site" })).toBeVisible();

    await page.goto(`${basePath}?tab=unknown`);
    await expect(tab("Details")).toHaveAttribute("aria-selected", "true");
    await tab("Pricing & OTA").click();
    const rate = page.getByLabel(/Nightly price/);
    await rate.fill("2750");
    await page.getByRole("link", { name: "Edit direct price and discount" }).click();
    await expect(page.getByLabel("Price per night")).toBeFocused();
    await expect(rate).toBeHidden();
    await page.goBack();
    await expect(tab("Pricing & OTA")).toHaveAttribute("aria-selected", "true");
    await expect(rate).toHaveValue("2750");
    expect(await owner.query(api.catalog.properties.listOtaRates, { propertyId })).toEqual([]);
  } finally {
    await owner.mutation(api.catalog.adminProperties.deleteDraft, { propertyId });
  }
});

test("phone villa sections keep drafts and warn before browser Back leaves the villa", async ({ page }) => {
  test.setTimeout(60_000);
  const owner = await signedInBackend(page);
  const propertyId = await owner.mutation(api.catalog.adminProperties.create, { name: "Villa draft navigation test" });
  try {
    await page.setViewportSize({ width: 360, height: 780 });
    await page.goto("/admin/properties");
    const villa = page.getByRole("link", { name: /Villa draft navigation test/ });
    await chooseBranchIfPrompted(page, villa);
    await villa.click();

    const name = page.getByRole("textbox", { name: "Name", exact: true });
    await name.fill("Unsaved villa name");
    const sectionPicker = page.getByRole("button", { name: "Villa sections: Details" });
    expect((await sectionPicker.boundingBox())?.height).toBeGreaterThanOrEqual(44);
    await sectionPicker.click();
    const sections = page.getByRole("dialog", { name: "Villa sections" });
    await sections.getByRole("button", { name: "Pricing & OTA" }).click();
    await expect(page).toHaveURL(/[?]tab=pricing$/);
    await page.evaluate(() => history.back());
    await expect(name).toHaveValue("Unsaved villa name");

    await page.evaluate(() => history.back());
    const confirm = page.getByRole("alertdialog", { name: "Discard unsaved changes?" });
    await confirm.getByRole("button", { name: "Keep editing" }).click();
    await expect(name).toHaveValue("Unsaved villa name");
    await expect(page).toHaveURL(new RegExp(`/admin/properties/${propertyId}`));

    await page.getByRole("link", { name: "All villas" }).click();
    await confirm.getByRole("button", { name: "Discard", exact: true }).click();
    await expect(villa).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(360);
  } finally {
    await owner.mutation(api.catalog.adminProperties.deleteDraft, { propertyId });
  }
});

type ChannelHealthFrame = {
  type: string;
  modifications?: {
    type: string;
    queryId: number;
    udfPath?: string;
    value?: { channels?: { channel: string; latestError: { at: number; message: string } | null }[] };
  }[];
};

test("phone channel diagnostics show a summary before opening full details", async ({ page }) => {
  test.setTimeout(60_000);
  await signedInBackend(page);
  await page.setViewportSize({ width: 390, height: 844 });

  const backend = new URL(process.env.NEXT_PUBLIC_CONVEX_URL!);
  const query = getFunctionName(api.settings.settings.channelHealth);
  const diagnostic = `Delivery failed: ${"synthetic-trace-".repeat(22)}`;
  await page.routeWebSocket((url) => url.host === backend.host, (socket) => {
    const server = socket.connectToServer();
    const queryIds = new Set<number>();
    socket.onMessage((message) => {
      if (typeof message === "string") {
        const frame = JSON.parse(message) as ChannelHealthFrame;
        if (frame.type === "ModifyQuerySet") {
          for (const update of frame.modifications ?? []) {
            if (update.type === "Add" && update.udfPath === query) queryIds.add(update.queryId);
            if (update.type === "Remove") queryIds.delete(update.queryId);
          }
        }
      }
      server.send(message);
    });
    server.onMessage((message) => {
      if (typeof message === "string") {
        const frame = JSON.parse(message) as ChannelHealthFrame;
        if (frame.type === "Transition") {
          const update = frame.modifications?.find((change) => change.type === "QueryUpdated" && queryIds.has(change.queryId));
          const line = update?.value?.channels?.find((channel) => channel.channel === "line");
          if (line) {
            line.latestError = { at: Date.parse("2026-09-10T12:34:00Z"), message: diagnostic };
            socket.send(JSON.stringify(frame));
            return;
          }
        }
      }
      socket.send(message);
    });
  });

  await page.goto("/admin/settings?tab=channels");
  const line = page.getByRole("listitem").filter({ has: page.getByRole("heading", { name: "LINE", exact: true }) });
  const summary = line.getByText(/Latest error at .*19:34.*Delivery failed/);
  await chooseBranchIfPrompted(page, summary);
  await expect(summary).toBeVisible();
  const detail = line.getByText(diagnostic, { exact: true });
  await expect(detail).toBeHidden();

  const disclosure = line.locator("summary").filter({ hasText: "Technical details" });
  await disclosure.focus();
  await page.keyboard.press("Enter");
  await expect(detail).toBeVisible();
  const box = await detail.boundingBox();
  expect(box).not.toBeNull();
  expect(box!.x + box!.width).toBeLessThanOrEqual(390);
  await page.keyboard.press("Enter");
  await expect(detail).toBeHidden();
  await expect(summary).toBeVisible();
});
