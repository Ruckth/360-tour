import type { Id } from "convex/_generated/dataModel";
import { useState } from "react";
import { createRoot } from "react-dom/client";
import { UseCredit } from "@/components/checkout/OrderCredit";
import { ReturnLotChoice } from "@/components/checkout/ReturnLotChoice";
import type { Choice } from "@/components/checkout/returns-desk";
import type { OrderView } from "@/components/checkout/types";
import { LONG } from "./layout/long-data";
import "./layout/fixture-mode";
import "@/app.css";

// Checkout parts no fuller fixture renders, each in a column with the panel's and sheet's 1rem inset.
// part=use-credit (default) or return-lots; use=1 ticks Use credit; fontSize=N sets the root size in px.
const params = new URLSearchParams(location.search);
if (params.has("fontSize")) document.documentElement.style.fontSize = `${Number(params.get("fontSize"))}px`;

const amount = 99_999_999;
const view = { order: { bookingId: null }, lines: [{ kind: "service", unitPrice: amount, qty: 1 }], totals: { due: amount } } as unknown as OrderView;
const credit = { available: amount, goodwill: 0, merging: false, customerId: "fixture" as Id<"customers">, branchId: "main" as Id<"branches"> };
const lots = [
  { lotId: "lot-long" as Id<"stockLots">, code: LONG.token, quantity: 2, expiresAt: Date.UTC(2027, 5, 30) },
  { lotId: "lot-short" as Id<"stockLots">, code: "TH-0042", quantity: 3, expiresAt: Date.UTC(2027, 8, 30) },
];

function Part() {
  const [use, setUse] = useState(params.get("use") === "1");
  const [choice, setChoice] = useState<Choice>({ units: 1, condition: "sellable", lotQuantities: {} });
  return params.get("part") === "return-lots"
    ? <ReturnLotChoice options={lots} choice={choice} disabled={false} onChange={setChoice} />
    : <UseCredit view={view} credit={credit} use={use} onUseChange={setUse} />;
}

createRoot(document.getElementById("root")!).render(<main className="p-4"><Part /></main>);
