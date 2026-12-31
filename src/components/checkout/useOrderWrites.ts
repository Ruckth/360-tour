import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { errorText } from "@/shared/format/errors";
import { commerceRefusal, refusalText } from "./commerce-refusals";
import type { CommerceCopy, CustomerId, OrderId } from "./types";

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

/**
 * One sale on screen. A write belongs to the sale that was showing when it was tapped, with that
 * sale's payer and loading state, which are always updated together.
 */
type Sale = { id: number; orderId: OrderId | null; payer: PayerArgs; loading: boolean };

/** What decides the sale identity: `own` is an order this sale's own write just created. */
type Identity = { id: number; orderId: OrderId | null; payerKey: string | null; own: OrderId | null };

/** The server's code for a refusal, when it sent one: what an alert is about, whatever its words. */
function errorCode(err: unknown): string | undefined {
  const data = err && typeof err === "object" && "data" in err ? (err as { data?: unknown }).data : undefined;
  const code = data && typeof data === "object" && "code" in data ? (data as { code?: unknown }).code : undefined;
  return typeof code === "string" ? code : undefined;
}

/**
 * Order writes, one after another, so a second tap before the order exists joins the same order.
 *
 * This hook owns the sale identity. `saleId` changes if and only if a new sale starts: switching to a
 * different order, the pending payer changing or going while there is no order, or the order on
 * screen changing from outside (browser history, a link). It doesn't change when this sale's own
 * write creates the order. Writes tapped earlier still land on their own order; once their sale is
 * gone they no longer move the screen or open prompts. Dialogs reset on `saleId`.
 * `copy`: the till's words, so a commerce refusal (an item a count pauses) reads in its language; without
 * it, the server's sentence.
 */
export function useOrderWrites(
  orderId: OrderId | null,
  onOrderChange: (orderId: OrderId | null) => void,
  onError: (message: string, code?: string) => void,
  onEarlierError?: (message: string) => void,
  payer: SalePayer = NO_PAYER,
  copy?: CommerceCopy,
) {
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  // Writes queued or running, so controls that must see the settled order (the coupon field) can wait.
  const [pending, setPending] = useState(0);
  const loading = Boolean(payer.loading);
  // The bills this screen's own taps started: only they can be left unkept (pos.leaveBill).
  const started = useRef(new Set<OrderId>());

  // The sale identity, derived during render from what is on screen.
  const [identity, setIdentity] = useState<Identity>({ id: 0, orderId, payerKey: payer.key, own: null });
  let current = identity;
  if (orderId !== identity.orderId) {
    const ownWrite = orderId !== null && orderId === identity.own;
    current = { id: ownWrite ? identity.id : identity.id + 1, orderId, payerKey: payer.key, own: null };
  } else if (orderId === null && payer.key !== identity.payerKey) {
    current = { ...identity, id: identity.id + 1, payerKey: payer.key };
  }
  if (current !== identity) setIdentity(current);
  const saleId = current.id;

  const sale = useRef<Sale>({ id: saleId, orderId, payer: payerArgs(payer), loading });
  const earlierFailure = useRef<{ orderId: OrderId | null; message: string } | null>(null);
  const refusedAlert = useRef(false);
  // One effect, before paint, keeps the sale in step: a new sale object when the identity changes,
  // and the payer arguments and loading flag together, so a tap never sees one without the other.
  useLayoutEffect(() => {
    const args = payerArgs({ key: payer.key, customerId: payer.customerId });
    if (sale.current.id !== saleId) sale.current = { id: saleId, orderId, payer: orderId === null ? args : {}, loading: orderId === null && loading };
    else if (orderId === null) Object.assign(sale.current, { payer: args, loading });
    else sale.current.loading = false;
    // The page's "still loading" alert clears itself once the payer is known.
    if (!loading && refusedAlert.current) {
      refusedAlert.current = false;
      onError("");
    }
    if (earlierFailure.current?.orderId === orderId) {
      onError(earlierFailure.current.message);
      onEarlierError?.("");
      earlierFailure.current = null;
    }
  }, [saleId, orderId, payer.key, payer.customerId, loading, onError, onEarlierError]);

  const run = useCallback<Run>(
    (task, then, onRefused) => {
      const mine = sale.current;
      // A write that would start the order while its payer is still being checked is refused, not
      // queued, and said once: in the caller's own place if it has one, else the page alert.
      if (mine.orderId === null && mine.loading) {
        if (onRefused) onRefused(PAYER_LOADING);
        else {
          refusedAlert.current = true;
          onError(PAYER_LOADING);
        }
        return Promise.resolve(false);
      }
      // Captured now: a later payer change belongs to a new sale, never to this write.
      const tapped = mine.orderId === null ? mine.payer : {};
      // Cleared by the tap, not when its turn comes: a refusal must outlive the saves already queued behind it.
      onError("");
      setPending((n) => n + 1);
      const next = queue.current.then(async () => {
        try {
          // Only a write that starts the order carries the payer; once an earlier write made it, none does.
          const result = await task(mine.orderId ?? undefined, mine.orderId === null ? tapped : {});
          const created = result && typeof result === "object" && "orderId" in result ? (result.orderId as OrderId) : undefined;
          if (created && created !== mine.orderId) {
            if (!mine.orderId) started.current.add(created);
            mine.orderId = created;
            if (sale.current === mine) {
              // This sale's own new order: the same sale, so its id stays when the screen moves to it.
              setIdentity((now) => (now.id === mine.id ? { ...now, own: created } : now));
              onOrderChange(created);
            }
          }
          if (then && sale.current === mine) then();
          return true;
        } catch (err) {
          const refusal = copy && commerceRefusal(err);
          const message = refusal ? refusalText(refusal, copy) : errorText(err, "That didn't save. Try again.");
          if (sale.current === mine || (mine.orderId !== null && sale.current.orderId === mine.orderId)) onError(message, errorCode(err));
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
    [onOrderChange, onError, onEarlierError, copy],
  );

  const switchTo = useCallback(
    (next: OrderId | null) => {
      // Reselecting the order already on screen is the same sale: pending writes keep their prompts.
      // The page still hears it. New order (null) always starts a new sale, so a late save on the
      // sale staff just left never brings them back to it.
      if (next !== null && next === sale.current.orderId) {
        onOrderChange(next);
        return;
      }
      const id = sale.current.id + 1;
      sale.current = { id, orderId: next, payer: {}, loading: false };
      setIdentity({ id, orderId: next, payerKey: null, own: null });
      onOrderChange(next);
    },
    [onOrderChange],
  );

  return { run, switchTo, busy: pending > 0, saleId, started };
}
