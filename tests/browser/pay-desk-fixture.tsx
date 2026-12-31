import { ConfirmProvider } from "@/components/admin/ConfirmDialog";
import { api } from "convex/_generated/api";
import { resolveCommerceSettings } from "convex/commerce/validators";
import { getFunctionName } from "convex/server";
import { registerFixtureFunctions } from "./convex-mock";
import type { Id } from "convex/_generated/dataModel";
import { IntlProvider } from "use-intl";
import { useState } from "react";
import { createRoot } from "react-dom/client";
import type { OrderId } from "@/components/checkout/types";
import { CheckoutView } from "@/components/checkout/CheckoutView";
import { ReceiptView } from "@/components/checkout/ReceiptView";
import { createFixtureBackend } from "./checkout-transport";
import en from "../../messages/en.json";
import th from "../../messages/th.json";
import commerceEn from "../../messages/commerce/en.json";
import commerceTh from "../../messages/commerce/th.json";
import "@/app.css";

/*
 * The real checkout on the fixture database with the pay desk wired as in production. The
 * database survives page reloads in this tab, so reload and resume can be checked for real.
 *   scenario=              tea (฿1,200) · big (฿3,000 + ฿2,000) · room (a dense stay with a room-bill tote)
 *                          · tote (a ฿1,900 product sale; shortage=1 tests physical availability review)
 *                          · stay (Anna's Lagoon Pool Villa balance, the guest has an email: the booking confirmation choice)
 *                          · range (Thai product review, deposit and fixed co-purchase)
 *                          · shop (a new bill, nothing on it yet, with six products for sale)
 *   net=600                every answer takes this long (slow-line.ts)
 *   back=1                 the app's own history, so the phone's Back closes the order sheet as it does live
 *   role=cashier           sign in as a cashier (manager otherwise)
 */
const params = new URLSearchParams(location.search);
const scenario = params.get("scenario") ?? "tea";
const rangedProducts = scenario === "range";
const role = params.get("role") === "cashier" ? "cashier" : "manager";
const staff = { role, email: "ploy@example.com" } as const;
if (params.has("back")) (await import("../../src/platform/navigation")).createGuardedHistory();
// Seeds as a manager (custom items need no approval), then signs in as the requested role.
const backend = await createFixtureBackend({ staff: { ...staff, role: "manager" } }, { key: "pay-desk-fixture" });
Object.assign(window, { payDesk: backend });

/** The owner's product-sales switch, on the settings row. */
async function productSales(flag: "everyone" | "off") {
  const [row] = await backend.fixtureRows("commerceSettings") as { _id: string; saleSwitches: Record<string, string> }[];
  await backend.patchFixtureRow("commerceSettings", row._id, { saleSwitches: { ...row.saleSwitches, products: flag } });
}
Object.assign(window, { productSales });

async function seed(): Promise<OrderId | null> {
  const actions = backend.useActions();
  await backend.insertFixtureRows([{ alias: "fxsettings01", table: "commerceSettings", fields: { key: "default", ...resolveCommerceSettings(null) } }]);
  if (rangedProducts) {
    const branch = (await backend.fixtureRows("branches")).find(row => row.key === "koh-samui");
    if (!branch) throw new Error("The pay-desk fixture needs its seeded Koh Samui branch.");
    await productSales("everyone");
    const rangedPrice = {
      minimum: 35000, maximum: 50000, deposit: 10000,
      conditions: "ราคาสุดท้ายขึ้นอยู่กับบรรจุภัณฑ์ที่เลือก",
      cancellationPolicy: "คืนเงินมัดจำเต็มจำนวนเมื่อยกเลิกก่อนวันรับสินค้า",
    };
    await backend.insertFixtureRows([
      { alias: "fxcat0range", table: "productCategories", fields: { name: "Shop", sort: 0 } },
      { alias: "fxprod0range", table: "products", fields: { categoryId: "fxcat0range", name: "Custom tea box", status: "active", vatProfile: "standard", options: [], minPrice: 35000, maxPrice: 50000, variantCount: 1, sort: 0, revision: 0 } },
      { alias: "fxvar0range", table: "productVariants", fields: { productId: "fxprod0range", productName: "Custom tea box", productStatus: "active", optionValueIds: [], label: "Custom tea box", price: 35000, rangedPrice, status: "active", revision: 0 } },
      { alias: "fxstock0range", table: "stockLevels", fields: { branchId: branch._id, productId: "fxprod0range", variantId: "fxvar0range", onHand: 5, revision: 0 } },
      { alias: "fxprod0fixed", table: "products", fields: { categoryId: "fxcat0range", name: "Fixed travel case", status: "active", vatProfile: "standard", options: [], minPrice: 15000, maxPrice: 15000, variantCount: 1, sort: 1, revision: 0 } },
      { alias: "fxvar0fixed", table: "productVariants", fields: { productId: "fxprod0fixed", productName: "Fixed travel case", productStatus: "active", optionValueIds: [], label: "Fixed travel case", price: 15000, status: "active", revision: 0 } },
      { alias: "fxstock0fixed", table: "stockLevels", fields: { branchId: branch._id, productId: "fxprod0fixed", variantId: "fxvar0fixed", onHand: 5, revision: 0 } },
    ]);
    const fixed = await backend.runFixtureMutation(getFunctionName(api.pos.retail.add), {
      branchId: branch._id, variantId: "fxvar0fixed", expectedPrice: 15000, quantity: 1, clientKey: "fixture-fixed-case",
    }) as { orderId: OrderId };
    return fixed.orderId;
  }
  if (scenario === "shop") {
    const branch = (await backend.fixtureRows("branches")).find(row => row.key === "koh-samui");
    if (!branch) throw new Error("The pay-desk fixture needs its seeded Koh Samui branch.");
    await productSales("everyone");
    const goods = [["Spa robe", 129000], ["Lemongrass oil", 45000], ["Beach tote", 35000], ["Tea set", 120000], ["Silk scarf", 89000], ["Candle", 29000]] as const;
    await backend.insertFixtureRows([
      { alias: "fxcat0shop", table: "productCategories", fields: { name: "Shop", sort: 0 } },
      ...goods.flatMap(([name, price], sort) => [
        { alias: `fxprod0shop${sort}`, table: "products" as const, fields: { categoryId: "fxcat0shop", name, status: "active", vatProfile: "standard", options: [], minPrice: price, maxPrice: price, variantCount: 1, sort, revision: 0 } },
        { alias: `fxvar0shop${sort}`, table: "productVariants" as const, fields: { productId: `fxprod0shop${sort}`, productName: name, productStatus: "active", optionValueIds: [], label: name, price, status: "active", revision: 0 } },
        { alias: `fxstock0shop${sort}`, table: "stockLevels" as const, fields: { branchId: branch._id, productId: `fxprod0shop${sort}`, variantId: `fxvar0shop${sort}`, onHand: 8, revision: 0 } },
      ]),
    ]);
    return null;
  }
  if (scenario === "big") {
    const { orderId } = await actions.addItem({ item: { kind: "extra", name: "Spa robe", price: 300000 } });
    await actions.addItem({ orderId, item: { kind: "extra", name: "Lemongrass oil", price: 200000 } });
    return orderId;
  }
  if (scenario === "room") {
    // A dense unpaid stay with a tote posted to its room: too large to pay in one go (v27 Settlement).
    const bookingId = "fxbkg000001" as Id<"bookings">;
    await backend.patchFixtureRow("bookings", bookingId, { nights: 601, paymentStatus: "pending", amountPaid: 0 });
    const { orderId } = await actions.openOrderFor({ bookingId });
    const { lineId } = await actions.addItem({ orderId, item: { kind: "extra", name: "Beach tote", price: 35000 } });
    await backend.insertFixtureRows([
      { alias: "fxcat0shop", table: "productCategories", fields: { name: "Shop", sort: 0 } },
      { alias: "fxprod0tote", table: "products", fields: { categoryId: "fxcat0shop", name: "Beach tote", status: "active", vatProfile: "standard", options: [], minPrice: 35000, maxPrice: 35000, variantCount: 1, sort: 0, revision: 0 } },
      { alias: "fxvar0tote", table: "productVariants", fields: { productId: "fxprod0tote", optionValueIds: [], label: "Beach tote", price: 35000, status: "active", revision: 0 } },
    ]);
    await backend.patchFixtureRow("orderLines", lineId, { kind: "product", variantId: "fxvar0tote" });
    return orderId;
  }
  if (scenario === "stay") {
    const bookingId = "fxbkg000001" as Id<"bookings">;
    await backend.patchFixtureRow("bookings", bookingId, { guestEmail: "anna@example.com" });
    return (await actions.openOrderFor({ bookingId })).orderId;
  }
  if (scenario === "tote") {
    // A ฿1,900 product sale with stock in hand and product sales on, so the owner can switch them
    // off after the card is charged (the sale can't be saved as it is: Swap or Give back).
    const { orderId, lineId } = await actions.addItem({ item: { kind: "extra", name: "Beach tote", price: 190000 } });
    const branch = (await backend.fixtureRows("branches")).find(row => row.key === "koh-samui");
    if (!branch) throw new Error("The pay-desk fixture needs its seeded Koh Samui branch.");
    await backend.insertFixtureRows([
      { alias: "fxcat0shop", table: "productCategories", fields: { name: "Shop", sort: 0 } },
      { alias: "fxprod0tote", table: "products", fields: { categoryId: "fxcat0shop", name: "Beach tote", status: "active", vatProfile: "standard", options: [], minPrice: 190000, maxPrice: 190000, variantCount: 1, sort: 0, revision: 0 } },
      { alias: "fxvar0tote", table: "productVariants", fields: { productId: "fxprod0tote", optionValueIds: [], label: "Beach tote", price: 190000, status: "active", revision: 0 } },
      { alias: "fxstock0tote", table: "stockLevels", fields: { branchId: branch._id, productId: "fxprod0tote", variantId: "fxvar0tote", onHand: params.has("shortage") ? 0 : 5, revision: 0 } },
    ]);
    await backend.patchFixtureRow("orderLines", lineId, { kind: "product", variantId: "fxvar0tote" });
    if (params.has("shortage")) await backend.patchFixtureRow("orders", orderId, { stockBranchId: branch._id });
    await productSales("everyone");
    return orderId;
  }
  return (await actions.addItem({ item: { kind: "extra", name: "Thai tea set", price: 120000 } })).orderId;
}

if (params.has("qr") && !backend.reused) {
  const config = { revision: 1, updatedAt: 1, updatedByEmail: staff.email, transferAccount: { version: 1, bankName: "Test Bank", accountName: "Cove Company Limited", accountNumber: "123-4-56789-0", promptPayId: "0105555123450" } };
  const [site] = await backend.fixtureRows("siteSettings") as { _id: string }[];
  if (site) await backend.patchFixtureRow("siteSettings", site._id, { guestPaymentConfig: config });
  else await backend.insertFixtureRows([{ alias: "fxsite00pay1", table: "siteSettings", fields: { key: "default", updatedAt: 1, updatedByEmail: staff.email, guestPaymentConfig: config } }]);
}

const ORDER_KEY = "pay-desk-fixture-order";
const initialOrder = (backend.reused ? sessionStorage.getItem(ORDER_KEY) as OrderId | null : null) ?? (backend.reused && scenario === "shop" ? null : await seed());
if (initialOrder) sessionStorage.setItem(ORDER_KEY, initialOrder);
if (role === "cashier") await backend.setStaff(staff);

if (rangedProducts) {
  const branchId = (await backend.fixtureRows("branches")).find(row => row.key === "koh-samui")?._id as Id<"branches"> | undefined;
  if (!branchId) throw new Error("The pay-desk fixture needs its seeded Koh Samui branch.");
  const products = await backend.readFixtureQuery(api.pos.retail.browse, {
    branchId, search: "", paginationOpts: { cursor: null, numItems: 24 },
  });
  registerFixtureFunctions({
    queries: {
      [getFunctionName(api.pos.retail.browse)]: () => products.page,
    },
    mutations: {
      [getFunctionName(api.pos.retail.add)]: (args: Record<string, unknown>) => backend.runFixtureMutation(getFunctionName(api.pos.retail.add), args),
    },
  });
}

function Harness() {
  const [orderId, setOrderId] = useState<OrderId | null>(initialOrder);
  const [receiptId, setReceiptId] = useState<OrderId | null>(null);
  return (
    <>
      <div className="flex h-dvh flex-col bg-background text-foreground" data-fixture-ready="">
        {receiptId ? (
          <div className="flex min-h-0 flex-1 overflow-y-auto" data-testid="receipt-screen">
            <ReceiptView orderId={receiptId} onNewSale={() => { setReceiptId(null); setOrderId(null); }} onOpenOrder={(id) => { setReceiptId(null); setOrderId(id); }} />
          </div>
        ) : (
          <CheckoutView orderId={orderId} onOrderChange={setOrderId} onPaid={setReceiptId} retail={rangedProducts || scenario === "shop"} />
        )}
      </div>
    </>
  );
}

createRoot(document.getElementById("root")!).render(
  <IntlProvider locale={rangedProducts ? "th" : "en"} timeZone="Asia/Bangkok" messages={rangedProducts ? { ...th, ...commerceTh } : { ...en, ...commerceEn }}>
    <ConfirmProvider><Harness /></ConfirmProvider>
  </IntlProvider>,
);
