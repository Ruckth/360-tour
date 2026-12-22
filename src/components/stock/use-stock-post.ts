import { useConvex, useMutation } from "convex/react";
import type { FunctionArgs } from "convex/server";
import { useState } from "react";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { createOperationKey, parseStockError } from "./stock-format";

type PostArgs = Omit<FunctionArgs<typeof api.commerce.stock.postOperation>, "operationKey">;
type PreviewArgs = FunctionArgs<typeof api.commerce.stock.previewOperation>;

/**
 * Posts one stock operation from a sheet. Every attempt at the same entry carries one operation key, so a retry never
 * posts twice; `renew` starts a new one when the person changes the entry or accepts a new balance. A post that failed
 * without the server's answer may have gone through, so `unanswered` holds it: send it again as it was, before asking
 * whether the balance moved (it may have moved because of that very post).
 */
export function useStockPost<Result>(prefix: string) {
  const convex = useConvex();
  const post = useMutation(api.commerce.stock.postOperation);
  const [operationKey, setOperationKey] = useState(() => createOperationKey(prefix));
  const [unanswered, setUnanswered] = useState<{ args: PostArgs; result: Result } | null>(null);

  function renew() {
    setOperationKey(createOperationKey(prefix));
    setUnanswered(null);
  }

  /** `result` is what to report once it posted; it comes back with the operation, on a retry too. */
  async function send(args: PostArgs, result: Result): Promise<{ operationId: Id<"stockOperations">; result: Result }> {
    try {
      return { operationId: await post({ ...args, operationKey }), result };
    } catch (cause) {
      // With a code the server refused it, so nothing posted.
      setUnanswered(parseStockError(cause, "").payload?.code ? null : { args, result });
      throw cause;
    }
  }

  return { renew, send, unanswered, preview: (args: PreviewArgs) => convex.query(api.commerce.stock.previewOperation, args) };
}
