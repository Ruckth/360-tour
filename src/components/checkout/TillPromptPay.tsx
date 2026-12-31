import { useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import { MAX_THAI_QR } from "convex/shared/money";
import PromptPayQr from "./PromptPayQr";
import { payCopy } from "./pay-desk-copy";

/** The QR under "Request ฿X by PromptPay". Nothing without a PromptPay number in Settings. */
export default function TillPromptPay({ amount }: { amount: number }) {
  const account = useQuery(api.pos.payDesk.promptPayAccount, {});
  if (!account || amount <= 0 || amount > MAX_THAI_QR) return null;
  return <PromptPayQr promptPayId={account.promptPayId} amount={amount} label={payCopy.t("pay.qrLabel", { amount: payCopy.money(amount) })} name={account.accountName} />;
}
