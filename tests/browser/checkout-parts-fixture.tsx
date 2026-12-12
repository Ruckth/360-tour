import { useState } from "react";
import { createRoot } from "react-dom/client";
import { UseCredit } from "@/components/checkout/OrderCredit";
import { ReturnLotChoice } from "@/components/checkout/ReturnLotChoice";
import type { Choice } from "@/components/checkout/returns-desk";
import type { OrderView, ReturnLotOptions } from "@/components/checkout/types";
import { LONG } from "./layout/long-data";
import "./layout/fixture-mode";
import "@/app.css";

/*
 * Two checkout parts on their own, for the layout suite: no fuller fixture renders them. Each sits
 * in a page-wide column with the order panel's and the return sheet's 1rem inset. Query parameters:
 *   part=use-credit    Use credit on a ฿999,999.99 bill with ฿999,999.99 available; use=1 ticks it
 *   part=return-lots   a partial return (one unit) from two lots, one with a long code
 *   fontSize=N         the root font size in px, for enlarged text
 */
const params = new URLSearchParams(location.search);
if (params.has("fontSize")) document.documentElement.style.fontSize = `${Number(params.get("fontSize"))}px`;

const amount = 99_999_999;
const view = { order: { bookingId: null }, lines: [{ kind: "service", unitPrice: amount, qty: 1 }], totals: { due: amount } } as unknown as OrderView;
const credit = { available: amount, goodwill: 0, merging: false, customerId: "fixture", branchId: "main" } as unknown as Parameters<typeof UseCredit>[0]["credit"];
const lots = [
  { lotId: "lot-long", code: LONG.token, quantity: 2, expiresAt: Date.UTC(2027, 5, 30) },
  { lotId: "lot-short", code: "TH-0042", quantity: 3, expiresAt: Date.UTC(2027, 8, 30) },
] as unknown as ReturnLotOptions["lots"];

function Part() {
  const [use, setUse] = useState(params.get("use") === "1");
  const [choice, setChoice] = useState<Choice>({ units: 1, condition: "sellable", lotQuantities: {} });
  return params.get("part") === "return-lots"
    ? <ReturnLotChoice options={lots} choice={choice} disabled={false} onChange={setChoice} />
    : <UseCredit view={view} credit={credit} use={use} onUseChange={setUse} />;
}

createRoot(document.getElementById("root")!).render(<main className="p-4"><Part /></main>);
