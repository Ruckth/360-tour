"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { errorText } from "@/lib/staff-bookings";
import type { CustomerId, OrderId } from "./backend";

/** What a write that starts the order adds to its arguments: the sale's payer, when it has one. */
export type PayerArgs = { customerId?: CustomerId };

/**
 * Runs an order write in order; the task gets its sale's order id (undefined before the first item)
 * and the payer arguments to spread into a write that may start the order.
 * `then` runs after it succeeds, only if that sale is still on screen (e.g. closing the customer dialog after a link).
 * `onRefused` shows a refusal where the caller asks (a dialog's own message) instead of the page alert.
 */
export type Run = (
  task: (orderId: OrderId | undefined, payer: PayerArgs) => Promise<unknown>,
  then?: () => void,
  onRefused?: (message: string) => void,
) => Promise<boolean>;

/**
 * Checkout's ?customer= payer for a sale with no order yet: `key` is the id from the link,
 * `customerId` is set once it is known to be linkable, and `loading` while that is being checked.
 * While it loads, Checkout disables the controls that would start the order, and `run` refuses any
 * write that would (an already open dialog, Enter in a search), so no sale starts without them.
 */
export type SalePayer = { key: string | null; customerId?: CustomerId; loading?: boolean };

export const PAYER_LOADING = "Customer is still loading. Try again in a moment.";

const NO_PAYER: SalePayer = { key: null };
const payerArgs = (payer: SalePayer): PayerArgs => (payer.customerId ? { customerId: payer.customerId } : {});

/** One sale on screen. A write belongs to the sale that was showing when it was tapped, with that sale's payer. */
type Sale = { orderId: OrderId | null; payerKey: string | null; payer: PayerArgs };

/**
 * Order writes, one after another, so a second tap before the order exists joins the same order.
 * Switching orders, or changing the pending payer before the order exists, starts a new sale: writes
 * tapped earlier still land on their own order, and when they finish they no longer move the screen
 * back to it or take in later writes. A write takes its sale's payer as it was when tapped.
 */
export function useOrderWrites(
  orderId: OrderId | null,
  onOrderChange: (orderId: OrderId | null) => void,
  onError: (message: string) => void,
  onEarlierError?: (message: string) => void,
  payer: SalePayer = NO_PAYER,
) {
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  // Writes queued or running, so controls that must see the settled order (the coupon field) can wait.
  const [pending, setPending] = useState(0);
  const sale = useRef<Sale>({ orderId, payerKey: payer.key, payer: payerArgs(payer) });
  const earlierFailure = useRef<{ orderId: OrderId | null; message: string } | null>(null);
  // Synced before paint, so a tap just after loading ends is never refused as still loading.
  const payerLoading = useRef(Boolean(payer.loading));
  const refusedAlert = useRef(false);
  useLayoutEffect(() => {
    payerLoading.current = Boolean(payer.loading);
    // The page's "still loading" alert clears itself once the payer is known.
    if (!payer.loading && refusedAlert.current) {
      refusedAlert.current = false;
      onError("");
    }
  }, [payer.loading, onError]);
  useEffect(() => {
    const changed = sale.current.orderId !== orderId || (orderId === null && sale.current.payerKey !== payer.key);
    if (changed) sale.current = { orderId, payerKey: payer.key, payer: payerArgs({ key: payer.key, customerId: payer.customerId }) };
    // The same payer, now known to be linkable: the sale takes it for writes tapped from now on.
    else if (orderId === null) sale.current.payer = payerArgs({ key: payer.key, customerId: payer.customerId });
    if (earlierFailure.current?.orderId === orderId) {
      onError(earlierFailure.current.message);
      onEarlierError?.("");
      earlierFailure.current = null;
    }
  }, [orderId, payer.key, payer.customerId, onError, onEarlierError]);

  const run = useCallback<Run>(
    (task, then, onRefused) => {
      const mine = sale.current;
      // A write that would start the order while its payer is still being checked is refused, not
      // queued, and said once: in the caller's own place if it has one, else the page alert.
      if (mine.orderId === null && payerLoading.current) {
        if (onRefused) onRefused(PAYER_LOADING);
        else {
          refusedAlert.current = true;
          onError(PAYER_LOADING);
        }
        return Promise.resolve(false);
      }
      // Captured now: a later payer change belongs to a new sale, never to this write.
      const tapped = mine.orderId === null ? mine.payer : {};
      setPending((n) => n + 1);
      const next = queue.current.then(async () => {
        try {
          if (sale.current === mine) onError("");
          // Only a write that starts the order carries the payer; once an earlier write made it, none does.
          const result = await task(mine.orderId ?? undefined, mine.orderId === null ? tapped : {});
          const created = result && typeof result === "object" && "orderId" in result ? (result.orderId as OrderId) : undefined;
          if (created && created !== mine.orderId) {
            mine.orderId = created;
            if (sale.current === mine) onOrderChange(created);
          }
          if (then && sale.current === mine) then();
          return true;
        } catch (err) {
          const message = errorText(err, "That didn't save. Try again.");
          if (sale.current === mine || (mine.orderId !== null && sale.current.orderId === mine.orderId)) onError(message);
          else {
            // A failed write on a sale that never got an order can't be recalled; never pin it onto the next new sale.
            if (mine.orderId !== null) earlierFailure.current = { orderId: mine.orderId, message };
            (onEarlierError ?? onError)(`A change on the previous order did not save: ${message}`);
          }
          return false;
        } finally {
          setPending((n) => n - 1);
        }
      });
      queue.current = next;
      return next;
    },
    [onOrderChange, onError, onEarlierError],
  );

  const switchTo = useCallback(
    (next: OrderId | null) => {
      sale.current = { orderId: next, payerKey: null, payer: {} };
      onOrderChange(next);
    },
    [onOrderChange],
  );

  return { run, switchTo, busy: pending > 0 };
}
