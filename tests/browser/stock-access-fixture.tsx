import type { Id } from "convex/_generated/dataModel";
import { createRoot } from "react-dom/client";
import { ConfirmProvider } from "@/components/admin/ConfirmDialog";
import { BranchStockAccessSheet } from "@/components/stock/BranchStockAccessSheet";
import { registerFixtureFunctions } from "./convex-mock";
import { layoutMode } from "./layout/fixture-mode";
import { LONG } from "./layout/long-data";
import "@/app.css";

/*
 * Stock › Branch stock access, open on fixture data (F-05). Query parameters:
 *   layout       long staff names, emails, a long contact and branch name (layout suite)
 *   theme=dark   the dark theme
 */
const params = new URLSearchParams(location.search);
document.documentElement.classList.toggle("dark", params.get("theme") === "dark");

// ?layout: eight staff with long Latin and Thai names, long emails and one with no name.
const people: Array<[string | undefined, string]> = layoutMode
  ? [LONG.name, LONG.thaiName, undefined, LONG.property].flatMap((name, i) => [[name, LONG.email.replace("nav-qa", `stock${i}`)], [`Malee ${i}`, `malee${i}@auraliscove.co`]] as Array<[string | undefined, string]>)
  : [["Siriporn Chaiyaporn", "siriporn@auraliscove.co"], ["Malee", "malee@auraliscove.co"]];
const grants = people.map(([name, email], index) => ({
  staffGrantId: `fxgrant${index}` as Id<"staffGrants">, email, name, role: index === 0 ? "manager" : "staff",
  stockGrant: index % 2 ? null : { roles: { requester: true, approver: index === 0, buyer: false, receiver: true, lead: false }, revision: 1 },
}));

registerFixtureFunctions({
  queries: {
    "commerce/stock:branchPolicy": () => ({
      directOrder: true, directReceipt: false, separateReceiving: true, revision: 1, directOrderLimit: 5_000_000, overReceiptTolerancePct: 5,
      receivingContact: layoutMode ? LONG.property : "Store room desk", receivingPhone: "+66 77 123 456",
    }),
    "commerce/stock:listGrants": () => grants,
  },
});

createRoot(document.getElementById("root")!).render(
  <ConfirmProvider>
    <main className="min-h-dvh bg-background p-4 text-foreground">
      <h1 className="text-xl">Stock balances</h1>
      <BranchStockAccessSheet branchId={"fx-samui" as Id<"branches">} branchName={layoutMode ? LONG.brand : "Koh Samui"} onClose={() => {}} onSaved={() => {}} />
    </main>
  </ConfirmProvider>,
);
