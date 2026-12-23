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
  /** What it puts in, in words, for a screen that offers to send it again. */
  what?: string;
};

/** A post kept to be sent again as it was. `doubt`: it got no answer, so it may have gone through. */
type Attempt = { key: string; entry: string; what?: string; doubt: boolean; again: () => Promise<void> };

/**
 * The save of a sheet that no revision guards. A post the server never answered may have gone through, so it is kept:
 * while the entry is as it was sent, it goes again exactly so, under its key, and the server answers with the first
 * result. Anything else is a new post under a new key, with the "may have posted" warning up until something tells
 * (`useStockPost`'s rule).
 *
 * `entry` is everything the person entered. Call `resend` before checking the form: the screen may have moved because of
 * that very post. While a post is `unanswered`, a control that would rewrite the entry by itself leaves it, and offers
 * `only` where there is one: only a press that says it posts may post.
 */
export function useKeptPost({ prefix, entry, saving, setSaving, several }: {
  prefix: string; entry: unknown; saving: boolean; setSaving: (saving: boolean) => void;
  /** What to warn with while more than one post is unanswered, where the sheet can name what it posts. */
  several?: string;
}) {
  const t = useTranslations("Commerce.stock.balances.adjust");
  const now = JSON.stringify(entry);
  // Oldest first. A newer post that is turned down says nothing about an older one.
  const [kept, setKept] = useState<readonly Attempt[]>([]);
  const inDoubt = kept.filter((attempt) => attempt.doubt);
  const only = inDoubt.length === 1 ? inDoubt[0] : undefined;

  /** `saving` stays on after a success, for a sheet that closes; one that stays open turns it off in `done`. */
  function send<Result>({ post, done, refused, what }: Save<Result>) {
    const key = createOperationKey(prefix);
    const others = (list: readonly Attempt[]) => list.filter((attempt) => attempt.key !== key);
    const keep = (doubt: boolean, resent: boolean) => setKept((list) => {
      const attempt = { key, entry: now, what, doubt, again: () => go(resent) };
      return list.some((other) => other.key === key) ? list.map((other) => (other.key === key ? attempt : other)) : [...list, attempt];
    });
    async function go(resent: boolean) {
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
          return refused(cause);
        }
        if (!refusedByServer(cause)) return keep(true, true);
        // A refusal of the same post, sent again, answers for the first try too: nothing posted. Unless the server
        // turned the caller away before it looked for the key.
        if (resent && refusedAtTheDoor(cause)) return refused(cause);
        setKept(others);
        return refused(cause);
      }
      setKept([]);
      done(result);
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
    /** `resend` would send the entry again while a different post is in doubt: it may add to that one. */
    resendAddsToAnother: kept.some((attempt) => attempt.entry === now) && inDoubt.some((attempt) => attempt.entry !== now),
    /** A post may have gone through and nothing has said. */
    unanswered: inDoubt.length > 0,
    /**
     * The unanswered post, while there is just one: `send` posts it again as it was, whatever the entry says now. With
     * more, nothing says which arrived, and sending one that didn't would add it to another that did.
     */
    only: only && { what: only.what, send: () => void only.again() },
    // With two in doubt no line may say it won't post twice: the one a tap doesn't resend may be in already.
    warning: saving || !inDoubt.length ? null
      : !only ? several ?? t("severalInDoubt")
      : t(only.entry === now ? "unanswered" : "inDoubt"),
  };
}
