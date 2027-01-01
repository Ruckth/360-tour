import { api } from "../../convex/_generated/api";
import { chooseBranchIfPrompted } from "../support/choose-branch.mjs";
import { signedInBackend } from "./backend";
import { expect, test } from "./fixtures";

test("the visual editor opens from the keyboard, places and moves a hotspot, and reloads the saved marker", async ({ page }) => {
  test.setTimeout(90_000);
  const owner = await signedInBackend(page);
  const propertyId = await owner.mutation(api.catalog.adminProperties.create, { name: "Visual hotspot test" });
  try {
    await owner.mutation(api.catalog.adminProperties.createRoom, {
      propertyId,
      name: "Living room",
      slug: "living",
      imagePath: "/tour/panoramas/v1/pool-villa-living-2048.webp",
    });
    await owner.mutation(api.catalog.adminProperties.createRoom, {
      propertyId,
      name: "Pool",
      slug: "pool",
      imagePath: "/tour/panoramas/v1/pool-villa-pool-2048.webp",
    });

    await page.goto(`/admin/properties/${propertyId}`);
    const roomsTab = page.getByRole("tab", { name: "360 rooms" });
    await chooseBranchIfPrompted(page, roomsTab);
    await roomsTab.click();
    // A room is one row; a tap opens it. The strip of pictures above it names the rooms too.
    const room = page.getByRole("button", { name: /^\d+\. Living/i, expanded: false });
    await room.click();
    const trigger = page.getByRole("listitem").filter({ has: page.getByLabel(/Room name · living/) })
      .getByRole("button", { name: "Edit hotspots" });
    // The production chunk loader remembers a failed import for the life of this document.
    // Exercise that failure after the room UI is ready, then recover with a fresh document.
    const chunks = /\/(?:_next\/static\/chunks|assets)\/[^/]+\.js(?:\?|$)/;
    await trigger.waitFor();
    await page.route(chunks, (route) => route.abort("failed"));
    await trigger.click();
    const failure = page.getByRole("dialog").filter({ has: page.getByRole("alert") });
    await expect(failure).toContainText("unsaved room edits");
    await page.unroute(chunks);
    await Promise.all([
      page.waitForEvent("load"),
      failure.getByRole("button", { name: "Reload page" }).click(),
    ]);
    await page.getByRole("tab", { name: "360 rooms" }).click();
    await room.click();
    await trigger.focus();
    await page.keyboard.press("Enter");

    const editor = page.getByRole("dialog", { name: "Hotspots · Living room" });
    const canvas = editor.locator("canvas");
    const label = editor.getByRole("textbox", { name: "Hotspot label" });
    // The canvas mounts before its image resolves. A new marker confirms the image is interactive.
    await expect.poll(async () => {
      if (await label.isVisible()) return true;
      await canvas.click();
      return label.isVisible();
    }).toBe(true);
    await editor.getByRole("combobox", { name: "Leads to room" }).click();
    await page.getByRole("option", { name: "Pool", exact: true }).click();
    await label.fill("Walk to the pool");
    await editor.getByRole("button", { name: "Done" }).click();

    const marker = editor.getByTestId("tour-hotspot");
    const before = await marker.boundingBox();
    expect(before).not.toBeNull();
    const x = before!.x + before!.width / 2;
    const y = before!.y + before!.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + 65, y - 30, { steps: 5 });
    await page.mouse.up();
    await expect.poll(async () => Math.abs((await marker.boundingBox())!.x - before!.x)).toBeGreaterThan(30);

    await page.setViewportSize({ width: 390, height: 844 });
    const list = editor.getByRole("complementary", { name: "Hotspot list" });
    const editPosition = list.getByRole("button", { name: /Edit Walk to the pool/ });
    if (await editPosition.getAttribute("aria-pressed") !== "true") {
      await editPosition.focus();
      await page.keyboard.press("Enter");
    }
    const elevation = list.getByRole("textbox", { name: "Elevation" });
    await elevation.fill("");
    await elevation.pressSequentially("-15");
    await elevation.press("Tab");
    await expect(elevation).toHaveValue("-15");
    const nudge = list.getByRole("button", { name: "Up 5°" });
    await nudge.focus();
    await page.keyboard.press("Enter");
    await expect(elevation).toHaveValue("-10");
    await list.getByRole("button", { name: "Close", exact: true }).click();
    await expect(editPosition).toBeFocused();

    await editor.getByRole("button", { name: "Save hotspots" }).click();
    await expect(editor).toHaveCount(0);
    await expect(trigger).toBeFocused();
    await expect(trigger).toHaveText("Edit hotspots (1)");
    const property = await owner.query(api.catalog.adminProperties.get, { propertyId });
    const hotspot = property?.rooms.find((room) => room.slug === "living")?.hotspots[0];
    expect(hotspot).toMatchObject({ label: "Walk to the pool", targetRoomSlug: "pool" });
    expect(Math.hypot(...hotspot!.position)).toBeCloseTo(360, 0);

    await page.keyboard.press("Enter");
    await expect(editor.getByTestId("tour-hotspot")).toHaveText("Walk to the pool");
    await expect(editor.getByRole("button", { name: "Save hotspots" })).toBeDisabled();
    const mode = editor.getByRole("group", { name: "Hotspot editing mode" });
    await expect(mode.getByRole("button", { name: "Look", exact: true })).toHaveAttribute("aria-pressed", "true");
    await expect(editor.getByRole("button", { name: "Add here", exact: true })).toHaveCount(0);
    await mode.getByRole("button", { name: "Add", exact: true }).click();
    await editor.getByRole("button", { name: "Add here", exact: true }).click();
    await expect(editor.getByRole("heading", { name: "Hotspots (2)" })).toBeVisible();
    await mode.getByRole("button", { name: "Undo", exact: true }).click();
    await expect(editor.getByRole("heading", { name: "Hotspots (1)" })).toBeVisible();
    await expect(editor.getByRole("button", { name: "Save hotspots" })).toBeDisabled();
    await page.keyboard.press("Escape");
    await expect(editor).toHaveCount(0);
    await expect(trigger).toBeFocused();
  } finally {
    await owner.mutation(api.catalog.adminProperties.deleteDraft, { propertyId });
  }
});
