const METHOD: Record<string, string> = {
  cash: "Cash", promptpay: "PromptPay", card: "Card", transfer: "Transfer", stripe: "Online (Stripe)", provider: "Online", order: "Through a bill", unrecorded: "Method not recorded", other: "Other",
};
/** How money was paid, in the words Today, the count and Reports share. */
export const methodName = (method: string) => METHOD[method] ?? method;
const ORDER = Object.keys(METHOD);
/** Cash first, then as the till shows them. */
export const byMethod = (a: { method: string }, b: { method: string }) => ORDER.indexOf(a.method) - ORDER.indexOf(b.method);
