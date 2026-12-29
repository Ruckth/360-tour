/** What the customer page's Money tab asks of the two refund forms it opens. */
export const REFUND_REASONS = ["Wrong charge", "Not happy", "Changed plan", "Paid twice"] as const;

/** `total` over the payments, the biggest first, never more than is left of one. */
export function spreadRefund(sources: readonly { key: string; left: number }[], total: number) {
  let rest = Math.max(0, total);
  return new Map([...sources].sort((a, b) => b.left - a.left).map(({ key, left }) => {
    const part = Math.min(left, rest);
    rest -= part;
    return [key, part];
  }));
}
