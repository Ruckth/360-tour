import { useConvex, useMutation } from "convex/react";
import type { FunctionArgs } from "convex/server";
import { useRef, useState } from "react";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { scanSettled, useScanParticipant } from "./scan/scan-run";
import { createOperationKey, parseStockError } from "./stock-format";

type PostArgs = Omit<FunctionArgs<typeof api.commerce.stock.postOperation>, "operationKey">;
type PreviewArgs = FunctionArgs<typeof api.commerce.stock.previewOperation>;

/** After a hidden difference first shows, how long a second tap on the post button is ignored. */
const SECOND_TAP_MS = 500;

/**
 * The second tap of a double tap lands before anyone can read the difference the first one showed. `arm` when a
 * difference comes into view; a post asked for while `tooSoon` is dropped.
 */
export function useSecondTapGuard() {
  const shownAt = useRef(0);
  return {
    arm: () => { shownAt.current = Date.now(); },
    tooSoon: () => Date.now() - shownAt.current < SECOND_TAP_MS,
  };
}

/** A post the server never answered. The "may have posted" warning tells of it, so callers show nothing of their own. */
export class UnansweredPost extends Error {}

/**
 * Posts one stock operation from a sheet. Every attempt at the same entry carries one operation key, so a retry never
 * posts twice; `renew` starts a new one when the person changes the entry or accepts a new balance. A post that failed
 * without the server's answer may have gone through, so `unanswered` holds it: send it again as it was, before asking
 * whether the balance moved (it may have moved because of that very post). `inDoubt` lasts until something tells whether
 * it went through: changing the entry starts a new attempt, but says nothing about the old one.
 */
export function useStockPost<Result>(prefix: string) {
  const convex = useConvex();
  const post = useMutation(api.commerce.stock.postOperation);
  const [operationKey, setOperationKey] = useState(() => createOperationKey(prefix));
  const [unanswered, setUnanswered] = useState<{ args: PostArgs; result: Result } | null>(null);
  const [inDoubt, setInDoubt] = useState(false);
  const posts = useRef(0);

  function renew() {
    setOperationKey(createOperationKey(prefix));
    setUnanswered(null);
  }

  // A barcode scanned into the sheet isn't a change to the entry: the attempt, and an unanswered post, stand.
  useScanParticipant(() => {
    const key = operationKey;
    const pending = unanswered;
    const sent = posts.current;
    return () => {
      // A put-back that comes late never undoes what a post since then has settled.
      if (posts.current !== sent) return;
      setOperationKey(key);
      setUnanswered(pending);
    };
  });

  /** `result` is what to report once it posted; it comes back with the operation, on a retry too. */
  async function send(args: PostArgs, result: Result): Promise<{ operationId: Id<"stockOperations">; result: Result }> {
    posts.current += 1;
    try {
      const operationId = await post({ ...args, operationKey });
      // An answer that lands while keys are coming in is noted after they are judged, or putting them back would undo it.
      await scanSettled();
      setInDoubt(false);
      return { operationId, result };
    } catch (cause) {
      await scanSettled();
      // With a code the server refused it, so nothing posted. That answers for an earlier try only when this was its resend.
      const refused = Boolean(parseStockError(cause, "").payload?.code);
      setUnanswered(refused ? null : { args, result });
      if (!refused) setInDoubt(true);
      else if (unanswered) setInDoubt(false);
      throw refused ? cause : new UnansweredPost();
    }
  }

  return { renew, send, unanswered, inDoubt, preview: (args: PreviewArgs) => convex.query(api.commerce.stock.previewOperation, args) };
}
