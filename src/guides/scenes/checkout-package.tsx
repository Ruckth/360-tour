import type { Id } from "convex/_generated/dataModel";
import { api } from "convex/_generated/api";
import { answer, write } from "../engine/fake-convex";
import { DAY, sampleBranch } from "../sample/resort";
import { checkoutSale, lineId } from "./checkout-sale";
import type { SceneMaker } from "./scene";

/** One package on sale at Checkout: it is sold to a guest on file and paid in cash. */
const packageId = "gpackage" as Id<"packages">, versionId = "gversion" as Id<"packageVersions">, grantId = "ggrant" as Id<"sessionGrants">;
const maya = { _id: "gmaya" as Id<"customers">, name: "Maya Lin", phone: "+66 81 555 0142", email: "maya@example.com", revision: 0, archivedAt: undefined, mergedInto: undefined };
const PRICE = 540_000, VAT = 35_327, DAYS = 180, NAME = "5 Thai massages", SERVICE = "Thai massage";

export const checkoutPackage: SceneMaker = () => {
  const now = Date.now();
  const sessions = { contentKey: "part-1", label: SERVICE, units: 5, paidShare: PRICE, vatBase: PRICE - VAT, vatProfile: "standard", grantId, tenderCells: [], returnedUnits: 0, returnedAmount: 0 };
  return checkoutSale({
    sells: "sessionPackages", price: PRICE, vat: VAT, customer: maya,
    line: { kind: "package", name: NAME, packageVersionId: versionId, packageChoices: [] },
    paidLine: { saleSnapshot: { label: NAME, paidShare: PRICE, vatBase: PRICE - VAT, contents: [sessions], chosenVariants: [], tenderCells: [], goodwillDiscounts: [], returnedUnits: 0, returnedAmount: 0 } },
    issued: [{ lineId, contentKey: "part-1", issuedExpiresAt: now + DAYS * DAY, editHistory: { targetType: "grant", targetId: grantId } }],
    reads: [
      answer(api.pos.packages.forSale)(() => [{ packageId, versionId, name: NAME, price: PRICE, days: DAYS, switch: "sessionPackages", parts: [{ kind: "session", contentKey: "part-1", units: 5, services: [SERVICE], serviceIds: ["gthai" as Id<"services">], gone: [], durationMins: [60], referenceUnitPrice: null }] }]),
      answer(api.pos.customers.searchCustomers)(({ query }) => maya.name.toLowerCase().includes(query.toLowerCase()) ? [maya] : []),
      answer(api.pos.vouchers.onOrder)(() => ({ offered: false, max: 2, block: null, vouchers: [] })),
      // Nothing in it comes from stock.
      answer(api.pos.payDesk.stockLines)(() => ({ sellMode: "warn", branchId: sampleBranch().id, branchName: sampleBranch().name, branchUnavailable: false, rows: [] })),
    ],
    writes: (added) => [write(api.pos.packages.addToOrder)(added)],
  });
};
