import { parseAmount } from "../admin-bookings-shared";
import { formatMoney } from "@/shared/format";

const SHARES = [30, 50] as const;

/** 30% and 50% of the whole price, in whole baht, while that is less than what is still owed. */
export function depositOffers(total: number, owed: number) {
  return SHARES.map((share) => ({ share, amount: Math.round((total * share) / 10_000) * 100 })).filter(({ amount }) => amount > 0 && amount < owed);
}

/** The amount typed, and why it can't be recorded. */
export function readDeposit(text: string, owed: number, currency: string): { amount: number | null; problem: string | null } {
  const amount = parseAmount(text);
  if (amount === null || amount <= 0) return { amount: null, problem: "Enter an amount, at most 2 decimals." };
  return amount > owed ? { amount: null, problem: `At most ${formatMoney(owed, currency)}: that is all this stay owes.` } : { amount, problem: null };
}
