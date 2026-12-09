import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { expect, it } from "vitest";

// Public URLs, layouts, and endpoints supported by the shipping Start router.
const routeIds = [
  "/admin",
  "/admin/",
  "/admin/$",
  "/admin/chats",
  "/admin/checkout/",
  "/admin/checkout/preview",
  "/admin/customers/",
  "/admin/customers/$id",
  "/admin/hotel",
  "/admin/leads",
  "/admin/marketing",
  "/admin/marketing/",
  "/admin/marketing/access",
  "/admin/marketing/affiliates",
  "/admin/marketing/campaigns",
  "/admin/marketing/coupons/",
  "/admin/marketing/coupons/$id",
  "/admin/marketing/dashboard",
  "/admin/marketing/links",
  "/admin/marketing/profitability/",
  "/admin/marketing/profitability/transactions",
  "/admin/properties/",
  "/admin/properties/$id",
  "/admin/questions",
  "/admin/receipt/",
  "/admin/receipt/$orderId",
  "/admin/settings",
  "/admin/staff",
  "/admin/staff/",
  "/admin/staff/$tab",
  "/admin/stock",
  "/admin/stock/",
  "/admin/stock/activity",
  "/admin/stock/balances",
  "/admin/stock/expansion",
  "/admin/stock/products",
  "/admin/stock/purchasing/",
  "/admin/stock/purchasing/orders/$id",
  "/admin/stock/purchasing/receipts/$id",
  "/admin/stock/purchasing/requests/$id",
  "/admin/today",
  "/admin/transfers",
  "/api/admin/chat/reply",
  "/api/admin/config-status",
  "/api/internal/villa-cache",
  "/api/messaging/image",
  "/dev/checkout-preview",
  "/display",
  "/robots.txt",
  "/service-fulfillment/",
  "/service-fulfillment/$appointmentId",
  "/sign-in",
  "/sign-up",
  "/sitemap.xml",
  "/{-$locale}/",
  "/{-$locale}/account",
  "/{-$locale}/account/",
  "/{-$locale}/account/bookings/",
  "/{-$locale}/account/bookings/$bookingKey",
  "/{-$locale}/account/points",
  "/{-$locale}/account/settings",
  "/{-$locale}/account/wallet",
  "/{-$locale}/booking/",
  "/{-$locale}/booking/pay",
  "/{-$locale}/booking/success",
  "/{-$locale}/chat",
  "/{-$locale}/experiences",
  "/{-$locale}/faq",
  "/{-$locale}/pay/$token",
  "/{-$locale}/privacy",
  "/{-$locale}/rooms/$id",
  "/{-$locale}/services",
  "/{-$locale}/terms",
  "/{-$locale}/trip/",
  "/{-$locale}/trip/$token",
];

it("registers the complete Start route contract", () => {
  const dir = path.resolve("src/start-app/routes");
  const files = readdirSync(dir);
  expect(files).toContain("__root.tsx");
  const actual = files.filter(file => file !== "__root.tsx").map(file => {
    const source = readFileSync(path.join(dir, file), "utf8");
    const id = source.match(/createFileRoute\(\s*["']([^"']+)["']/)?.[1];
    expect(id, file).toBeDefined();
    return id;
  });
  expect(actual.sort()).toEqual(routeIds);
});
