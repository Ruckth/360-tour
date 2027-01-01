import type { FunctionReturnType } from "convex/server";
import type { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { createRoot } from "react-dom/client";
import { IntlProvider } from "use-intl";
import { AdminVouchersView } from "@/components/admin/AdminVouchersView";
import { ConfirmProvider } from "@/components/admin/ConfirmDialog";
import { registerFixtureFunctions } from "./convex-mock";
import en from "../../messages/en.json";
import "@/app.css";

/*
 * Staff bookings › Packages & vouchers on fixture data. Query parameter:
 *   owed=some|none|more|hidden   what guests still hold: something (the default), nothing, more than one answer reads, or not theirs to see
 */
type Owed = NonNullable<FunctionReturnType<typeof api.pos.vouchers.owed>>;
const owed = new URLSearchParams(location.search).get("owed") ?? "some";
const none = { owed: 0, sold: 0, used: 0, givenBack: 0 };
const nothing: Owed = { vouchers: none, sessions: { ...none, count: 0 }, credit: none, goodwill: { amount: 0, sessions: 0 }, kept: 0, more: false };
const held: Owed = {
  vouchers: { owed: 1_845_000, sold: 1_200_000, used: 355_000, givenBack: 0 }, sessions: { owed: 12_636_050, count: 117, sold: 5_400_000, used: 2_268_000, givenBack: 432_000 },
  credit: { owed: 640_000, sold: 500_000, used: 160_000, givenBack: 0 }, goodwill: { amount: 150_000, sessions: 3 }, kept: 864_000, more: owed === "more",
};
const month = { paid: 0, count: 0, more: false };

registerFixtureFunctions({
  queries: {
    "commerce/vouchers:products": (): FunctionReturnType<typeof api.commerce.vouchers.products> => ({
      selling: "everyone", canTurnOn: true, defaultDays: 365,
      products: [{ templateId: "vt1" as Id<"voucherTemplates">, name: "Birthday gift", amount: 200_000, days: 365, onSale: true, revision: 1 }],
    }),
    "commerce/packages:packages": (): FunctionReturnType<typeof api.commerce.packages.packages> => ({
      selling: { sessionPackages: "everyone", mixedPackages: "everyone" }, canTurnOn: true, defaultDays: 180, passOnAllowed: true, keepsExpiredValue: true, packages: [],
    }),
    "pos/vouchers:sold": (): FunctionReturnType<typeof api.pos.vouchers.sold> => ({
      page: [{ kind: "voucher", voucherId: "v1" as Id<"vouchers">, soldAt: Date.now() - 86_400_000, who: "Mia", amount: 200_000, left: 145_000, state: "active" }], isDone: true, continueCursor: "",
    }),
    "pos/vouchers:expiredUnused": () => ({ thisMonth: month, lastMonth: { ...month, paid: 170_000, count: 2 } }),
    "pos/vouchers:owed": () => owed === "hidden" ? null : owed === "none" ? nothing : held,
  },
});
createRoot(document.getElementById("root")!).render(
  <IntlProvider locale="en" timeZone="Asia/Bangkok" messages={en}>
    <ConfirmProvider><main className="p-4 md:p-6"><AdminVouchersView /></main></ConfirmProvider>
  </IntlProvider>,
);
