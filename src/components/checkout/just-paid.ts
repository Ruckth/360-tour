/*
 * The bill that was just paid on this page. Its receipt takes the focus and is read out once, with its total and change;
 * a receipt opened any other way is not.
 */

let paid: string | null = null;

export const markJustPaid = (orderId: string) => { paid = orderId; };

/** Whether this receipt is that bill's; true once. */
export function takeJustPaid(orderId: string) {
  if (paid !== orderId) return false;
  paid = null;
  return true;
}
