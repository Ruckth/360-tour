import { useState } from "react";
import { useTranslations } from "use-intl";
import { isStockWriteConflict } from "@/lib/stock-posting";
import { scanSettled } from "./scan/scan-run";
import { createOperationKey, refusedByServer } from "./stock-format";

type Save<Result> = {
  /** Posts what was entered, under this key. */
  post: (operationKey: string) => Promise<Result>;
  done: (result: Result) => void;
  /** The server turned it down: say why. */
  refused: (cause: unknown) => void;
};

/**
 * The save of a sheet that no revision guards. A post the server never answered may have gone through, so it is kept:
 * while the entry is as it was sent, it goes again exactly so, under its key, and the server answers with the first
 * result. Anything else is a new post under a new key, with the "may have posted" warning up until something tells
 * (`useStockPost`'s rule).
 *
 * `entry` is everything the person entered. Call `resend` before checking the form: the screen may have moved because of
 * that very post.
 */
export function useKeptPost({ prefix, entry, saving, setSaving }: {
  prefix: string; entry: unknown; saving: boolean; setSaving: (saving: boolean) => void;
}) {
  const t = useTranslations("Commerce.stock.balances.adjust");
  const now = JSON.stringify(entry);
  const [kept, setKept] = useState<{ entry: string; again: () => Promise<void> } | null>(null);
  const [inDoubt, setInDoubt] = useState(false);
  const same = kept?.entry === now;

  /** `saving` stays on after a success, for a sheet that closes; one that stays open turns it off in `done`. */
  function send<Result>({ post, done, refused }: Save<Result>) {
    const operationKey = createOperationKey(prefix);
    async function go(resent: boolean): Promise<void> {
      setSaving(true);
      let result: Result;
      try {
        result = await post(operationKey);
      } catch (cause) {
        // Keys still coming may be a scan, which puts the sheet back; the answer goes on top of that.
        await scanSettled();
        setSaving(false);
        // The database turned it away: nothing posted, and the same post may go again.
        if (isStockWriteConflict(cause)) {
          setKept({ entry: now, again: () => go(resent) });
          return refused(cause);
        }
        if (!refusedByServer(cause)) {
          setKept({ entry: now, again: () => go(true) });
          setInDoubt(true);
          return;
        }
        setKept(null);
        // A refusal of the same post, sent again, answers for the first try too: nothing posted.
        if (resent) setInDoubt(false);
        return refused(cause);
      }
      setKept(null);
      setInDoubt(false);
      done(result);
    }
    return go(false);
  }

  return {
    send,
    /** Sends an unanswered post again, if the entry is still the one it sent. */
    resend() {
      if (!kept || !same) return false;
      void kept.again();
      return true;
    },
    warning: inDoubt && !saving ? t(same ? "unanswered" : "inDoubt") : null,
  };
}
