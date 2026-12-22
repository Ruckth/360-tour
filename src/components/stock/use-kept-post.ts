import { useState } from "react";
import { useTranslations } from "use-intl";
import { isStockWriteConflict } from "@/lib/stock-posting";
import { scanSettled } from "./scan/scan-run";
import { createOperationKey, refusedAtTheDoor, refusedByServer } from "./stock-format";

type Save<Result> = {
  /** Posts what was entered, under this key. */
  post: (operationKey: string) => Promise<Result>;
  done: (result: Result) => void;
  /** The server turned it down: say why. */
  refused: (cause: unknown) => void;
};

/** What came of a post: in stock or saved, turned down, or still not known. */
type Outcome = "posted" | "refused" | "unanswered";
/** A post kept to be sent again as it was. `doubt`: it got no answer, so it may have gone through. */
type Attempt = { key: string; entry: string; doubt: boolean; again: () => Promise<Outcome> };

/**
 * The save of a sheet that no revision guards. A post the server never answered may have gone through, so it is kept:
 * while the entry is as it was sent, it goes again exactly so, under its key, and the server answers with the first
 * result. Anything else is a new post under a new key, with the "may have posted" warning up until something tells
 * (`useStockPost`'s rule).
 *
 * `entry` is everything the person entered. Call `resend` before checking the form: the screen may have moved because of
 * that very post. Call `settle` before the sheet rewrites the entry by itself.
 */
export function useKeptPost({ prefix, entry, saving, setSaving }: {
  prefix: string; entry: unknown; saving: boolean; setSaving: (saving: boolean) => void;
}) {
  const t = useTranslations("Commerce.stock.balances.adjust");
  const now = JSON.stringify(entry);
  // Oldest first. A newer post that is turned down says nothing about an older one.
  const [kept, setKept] = useState<readonly Attempt[]>([]);
  const inDoubt = kept.filter((attempt) => attempt.doubt);

  /** `saving` stays on after a success, for a sheet that closes; one that stays open turns it off in `done`. */
  function send<Result>({ post, done, refused }: Save<Result>) {
    const key = createOperationKey(prefix);
    const others = (list: readonly Attempt[]) => list.filter((attempt) => attempt.key !== key);
    const keep = (doubt: boolean, resent: boolean) => setKept((list) => {
      const attempt = { key, entry: now, doubt, again: () => go(resent) };
      return list.some((other) => other.key === key) ? list.map((other) => (other.key === key ? attempt : other)) : [...list, attempt];
    });
    async function go(resent: boolean): Promise<Outcome> {
      setSaving(true);
      let result: Result;
      try {
        result = await post(key);
      } catch (cause) {
        // Keys still coming may be a scan, which puts the sheet back; the answer goes on top of that.
        await scanSettled();
        setSaving(false);
        // The database turned it away: nothing posted, and the same post may go again.
        if (isStockWriteConflict(cause)) {
          keep(resent, resent);
          refused(cause);
          return resent ? "unanswered" : "refused";
        }
        if (!refusedByServer(cause)) {
          keep(true, true);
          return "unanswered";
        }
        // A refusal of the same post, sent again, answers for the first try too: nothing posted. Unless the server
        // turned the caller away before it looked for the key.
        if (resent && refusedAtTheDoor(cause)) {
          refused(cause);
          return "unanswered";
        }
        setKept(others);
        refused(cause);
        return "refused";
      }
      setKept([]);
      done(result);
      return "posted";
    }
    return go(false);
  }

  return {
    send,
    /** Sends a kept post again, if the entry is still the one it sent. */
    resend() {
      const attempt = kept.find((other) => other.entry === now);
      if (!attempt) return false;
      void attempt.again();
      return true;
    },
    /** A post may have gone through and nothing has said. */
    unanswered: inDoubt.length > 0,
    /**
     * Sends every unanswered post again as it was, oldest first, whatever the entry says now. "refused" when the server
     * turned them all down, so nothing posted.
     */
    async settle(): Promise<Outcome> {
      for (const attempt of inDoubt) {
        const outcome = await attempt.again();
        if (outcome !== "refused") return outcome;
      }
      return "refused";
    },
    warning: inDoubt.length > 0 && !saving ? t(inDoubt.some((attempt) => attempt.entry === now) ? "unanswered" : "inDoubt") : null,
  };
}
