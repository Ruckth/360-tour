import type { ChangeRow } from "@/lib/schedule-changes";
import { formatMoney } from "@/shared/format";

/** What the customer page's Money tab asks of the two refund forms it opens. */
export const REFUND_REASONS = ["Wrong charge", "Not happy", "Changed plan", "Paid twice"] as const;

/** What is given back and what stays, in figures that always change: never a price beside "No change". */
export function givenBackRows(money: { refunded: number; net: number }, amount: number | null, currency: string): ChangeRow[] {
  const give = amount !== null && Number.isSafeInteger(amount) && amount > 0 && amount <= money.net ? amount : null;
  return [
    { label: "Given back", before: formatMoney(money.refunded, currency), after: give === null ? "Enter an amount" : formatMoney(money.refunded + give, currency) },
    { label: "Still paid", before: formatMoney(money.net, currency), after: give === null ? "Enter an amount" : formatMoney(money.net - give, currency) },
  ];
}
