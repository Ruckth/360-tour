"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { errorText } from "@/lib/staff-bookings";
import type { CustomerId, OrderId } from "./backend";

/** What a write that starts the order adds to its arguments: the sale's payer, when it has one. */
export type PayerArgs = { customerId?: CustomerId };

/**
 * Runs an order write in order; the task gets its sale's order id (undefined before the first item)
 * and the payer arguments to spread into a write that may start the order.
 * `then` runs after it succeeds, only if that sale is still on screen (e.g. closing the customer dialog after a link).
 */
export type Run = (task: (orderId: OrderId | undefined, payer: PayerArgs) => Promise<unknown>, then?: () => void) => Promise<boolean>;

/**
 * Checkout's ?customer= payer for a sale with no order yet: `key` is the id from the link, `customerId`
 * is set once it is known to be linkable, and `loading` while that is being checked.
 */
export type PendingPayer = { key: string | null; customerId?: CustomerId; loading: boolean };

const NO_PAYER: PendingPayer = { key: null, loading: false };

/** One sale on screen. A write belongs to the sale that was showing when it was tapped, with that sale's payer. */
type Sale = { orderId: OrderId | null; payerKey: string | null };

/**
 * Order writes, one after another, so a second tap before the order exists joins the same order.
 * Switching orders, or changing the pending payer before the order exists, starts a new sale: writes
 * tapped earlier still land on their own order, and when they finish they no longer move the screen
 * back to it or take in later writes. A write that would start the order waits while its payer is checked.
 */
export function useOrderWrites(
  orderId: OrderId | null,
  onOrderChange: (orderId: OrderId | null) => void,
  onError: (message: string) => void,
  onEarlierError?: (message: string) => void,
  payer: PendingPayer = NO_PAYER,
) {
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  // Writes queued or running, so controls that must see the settled order (the coupon field) can wait.
  const [pending, setPending] = useState(0);
  const sale = useRef<Sale>({ orderId, payerKey: payer.key });
  const earlierFailure = useRef<{ orderId: OrderId | null; message: string } | null>(null);
  const currentPayer = useRef(payer);
  // Settles once the payer check finishes, so a first tap made while it loads waits instead of dropping the payer.
  const checked = useRef<{ promise: Promise<void>; resolve: () => void } | null>(null);
  useEffect(() => {
    if (sale.current.orderId !== orderId || (orderId === null && sale.current.payerKey !== payer.key)) sale.current = { orderId, payerKey: payer.key };
    if (earlierFailure.current?.orderId === orderId) {
      onError(earlierFailure.current.message);
      onEarlierError?.("");
      earlierFailure.current = null;
    }
  }, [orderId, payer.key, onError, onEarlierError]);
  useEffect(() => {
    currentPayer.current = { key: payer.key, customerId: payer.customerId, loading: payer.loading };
    if (payer.loading) {
      if (!checked.current) {
        let resolve!: () => void;
        const promise = new Promise<void>((done) => { resolve = done; });
        checked.current = { promise, resolve };
      }
    } else {
      checked.current?.resolve();
      checked.current = null;
    }
  }, [payer.key, payer.customerId, payer.loading]);
  // A payer check left waiting when the page goes must not hold the queue.
  useEffect(() => () => checked.current?.resolve(), []);

  const run = useCallback<Run>(
    (task, then) => {
      const mine = sale.current;
      setPending((n) => n + 1);
      const next = queue.current.then(async () => {
        try {
          if (sale.current === mine) onError("");
          if (mine.orderId === null && mine.payerKey !== null) await checked.current?.promise;
          // Only a write that starts the order carries the payer, and only the payer this sale was tapped with.
          const now = currentPayer.current;
          const payerArgs: PayerArgs = mine.orderId === null && now.key === mine.payerKey && now.customerId ? { customerId: now.customerId } : {};
          const result = await task(mine.orderId ?? undefined, payerArgs);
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
      sale.current = { orderId: next, payerKey: null };
      onOrderChange(next);
    },
    [onOrderChange],
  );

  return { run, switchTo, busy: pending > 0 };
}
