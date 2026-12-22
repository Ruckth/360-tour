import { expect, test, type Page } from "@playwright/test";
import type { StockPerson } from "../support/stock-people";

/*
 * The links other pages and Today use to open one Stock job (src/components/stock/job-links.ts; their exact strings are
 * held by stock-job-links.test.ts). Each is opened as a fresh address and has to show that job.
 */
test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

const errors: string[] = [];
test.beforeEach(({ page }) => {
  errors.length = 0;
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => { if (message.type() === "error") errors.push(message.text()); });
});
test.afterEach(() => { expect(errors).toEqual([]); });

const HUB = "/admin/stock/purchasing";
const EXPANSION = "/admin/stock/expansion";
const ARRIVING = `${EXPANSION}?view=transfers&direction=destination&status=inTransit`;

async function open(page: Page, path: string, as: StockPerson) {
  await page.goto(`/tests/browser/stock.html?${new URLSearchParams({ path, as })}`);
  await page.locator(`[data-signed-in=${as}]`).waitFor();
}
/** The address the app is at, as the fixture keeps it in `path=`. */
const address = (page: Page) => new URL(new URL(page.url()).searchParams.get("path") ?? "/", "http://fixture");
/** Opens a link on the database already in use, as tapping it would, so ids read from a page still exist. */
async function follow(page: Page, href: string, as: StockPerson) {
  await page.evaluate(([href, as]) => (window as unknown as { stockFixture: { as: (person: string, href: string) => void } }).stockFixture.as(as, href), [href, as] as const);
  await page.locator(`[data-signed-in=${as}]`).waitFor();
}
const main = (page: Page) => page.locator("main");

test("deliveries due, and one order with its receive sheet open", async ({ page }) => {
  await open(page, `${HUB}?tab=orders&orderFilter=due`, "receiver");
  const row = page.getByRole("row").filter({ hasText: "Andaman Linen Supply" });
  await expect(row.getByRole("button", { name: /^Receive PO-/ })).toBeVisible();
  await row.getByRole("link", { name: /^PO-/ }).tap();
  await expect(page).toHaveURL(/orders%2F/);
  await follow(page, `${address(page).pathname}?receive=1`, "receiver");
  await expect(page.getByRole("dialog").getByRole("button", { name: "Receive 48 units", exact: true })).toBeVisible();
  await expect.poll(() => address(page).searchParams.get("receive")).toBeNull();
});

test("requests to approve, requests to order and held deliveries", async ({ page }) => {
  await open(page, `${HUB}?tab=requests&requestFilter=awaiting_approval`, "approver");
  await expect(page.getByRole("button", { name: /^Approve PR-/ })).toBeVisible();
  await follow(page, `${HUB}?tab=requests&requestFilter=approved`, "buyer");
  await expect(page.getByRole("button", { name: /^Create order from PR-/ })).toBeVisible();
  await follow(page, `${HUB}?tab=holds&holdStatus=open`, "owner");
  await expect(page.getByRole("button", { name: /^Accept / }).first()).toBeVisible();
});

test("transfers arriving, and the one transfer open", async ({ page }) => {
  await open(page, ARRIVING, "receiver");
  await expect(page.getByText("Incoming · In transit")).toBeVisible();
  await main(page).getByRole("button", { name: "Receive", exact: true }).tap();
  await expect.poll(() => address(page).searchParams.get("transferId")).not.toBeNull();
  await follow(page, `${ARRIVING}&transferId=${address(page).searchParams.get("transferId")}`, "receiver");
  await expect(page.getByRole("dialog").getByRole("button", { name: "Receive all 24", exact: true })).toBeVisible();
});

test("a new transfer from an item, and that item's movements", async ({ page }) => {
  await open(page, `${EXPANSION}?view=lots&expiry=expired`, "owner");
  await page.getByRole("listitem").filter({ hasText: "AG-1125" }).getByRole("button", { name: "View lots" }).tap();
  await expect.poll(() => address(page).searchParams.get("variantId")).not.toBeNull();
  const variantId = address(page).searchParams.get("variantId")!;

  await follow(page, `${EXPANSION}?view=transfers&newTransferVariantId=${variantId}`, "owner");
  await expect(page.getByRole("dialog")).toContainText("Aloe vera gel");
  await expect.poll(() => address(page).searchParams.get("newTransferVariantId")).toBeNull();

  await follow(page, `/admin/stock/activity?variantId=${variantId}`, "lead");
  const rows = main(page).getByRole("button", { name: /Aloe vera gel/ }).filter({ visible: true });
  await expect(rows.first()).toBeVisible();
  // Only that item: every row opened from this list is one of its movements.
  await expect(main(page).getByText(/Bath towel|Sarong|soy candle/i).filter({ visible: true })).toHaveCount(0);
});

test("one movement", async ({ page }) => {
  await open(page, "/admin/stock/activity", "lead");
  await main(page).getByRole("button", { name: /receipt · / }).filter({ visible: true }).first().tap();
  const receipt = page.getByRole("dialog").getByRole("link", { name: "Correct on receipt" });
  const movementId = new URL((await receipt.getAttribute("href"))!, "http://fixture").searchParams.get("focusMovement")!;
  const title = await page.getByRole("dialog").locator("[data-slot=sheet-header] p").innerText();
  await follow(page, `/admin/stock/activity?movementId=${movementId}`, "lead");
  await expect(page.getByRole("dialog", { name: "Movement details" })).toContainText(title);
});

const BALANCES = "/admin/stock/balances";

test("items to recount with their count sheet, and the low stock list", async ({ page }) => {
  await open(page, `${BALANCES}?view=recount&job=count`, "receiver");
  await expect(page.getByRole("dialog", { name: /^Count stock/ })).toBeVisible();
  await expect.poll(() => address(page).searchParams.get("job")).toBeNull();
  await follow(page, `${BALANCES}?view=low-stock`, "requester");
  await expect(page.getByRole("button", { name: /^Request (all )?\d/ })).toBeVisible();
});

test("count, receive and write off one item", async ({ page }) => {
  await open(page, `${BALANCES}?q=RET-DIF-100`, "lead");
  await page.getByRole("row").filter({ hasText: "RET-DIF-100" }).getByRole("button", { name: /^More actions/ }).tap();
  await page.getByRole("menuitem", { name: "Activity", exact: true }).tap();
  await expect.poll(() => address(page).searchParams.get("variantId")).not.toBeNull();
  const variantId = address(page).searchParams.get("variantId")!;

  for (const [param, as, name] of [["countVariantId", "receiver", /^Count stock/], ["receiveVariantId", "receiver", /Receive delivery/], ["writeOffVariantId", "lead", /^Write off/]] as const) {
    await follow(page, `${BALANCES}?${param}=${variantId}`, as);
    await expect(page.getByRole("dialog", { name }), param).toContainText("RET-DIF-100");
    await expect.poll(() => address(page).searchParams.get(param), param).toBeNull();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);
  }
});

test("the expired lots review", async ({ page }) => {
  await open(page, `${BALANCES}?job=expired`, "lead");
  await expect(page.getByTestId("expired-lots-review").getByRole("button", { name: /^Write off 3 lots/ })).toBeVisible();
  await expect.poll(() => address(page).searchParams.get("job")).toBeNull();
});

test("counts to review: the list, and the one count waiting", async ({ page }) => {
  await open(page, "/admin/stock/counts", "lead");
  const card = page.getByTestId("count-card-approve");
  const href = (await card.getByRole("link").first().getAttribute("href"))!;
  expect(href).toMatch(/^\/admin\/stock\/counts\/\w+/);
  await follow(page, href, "lead");
  await expect(page.getByRole("heading", { name: "Review count · Koh Samui" })).toBeVisible();
});
