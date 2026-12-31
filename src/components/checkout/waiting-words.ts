import type { FunctionReturnType } from "convex/server";
import type { api } from "convex/_generated/api";
import { formatMoney } from "@/shared/format";

export type WaitingBill = FunctionReturnType<typeof api.pos.payDesk.waitingBills>[number];
const METHOD_WORDS = { cash: "cash", promptpay: "PromptPay", card: "card", transfer: "transfer" } as const;

export function waitingWords(bill: WaitingBill) {
  const amount = formatMoney(bill.amount, "THB");
  if (bill.state === "taken") return `${amount} taken, sale not saved`;
  return bill.state === "waiting" && bill.method ? `Waiting ${amount} ${METHOD_WORDS[bill.method]}` : `Payment open ${amount}`;
}
