import { ConvexReactClient } from "convex/react";
import { getFunctionName } from "convex/server";
import { SHARED_PAGES } from "./first-page";

/** Writes the app sends by itself. None of them is something a person typed or pressed and is waiting to see saved. */
const BY_ITSELF = new Set([
  "auth/staffAccess:syncMyDisplayName", "commerce/tills:acknowledge", "marketing/profitability:prepareTransactions", "marketing/profitViews:openView",
  "marketing/public:startSession", "marketing/report:noteCouponRefusal", "messaging/chat:closeSession", "messaging/chat:touchSession",
  "messaging/chatSuggestions:markClicked", "messaging/chatSuggestions:markShown", "pos/displays:heartbeat", "pos/displays:releaseDisplay",
  "pos/displays:renewDriverLease", "pos/displays:showOrder",
  "pos/receiptLinks:markOpened", "pos/staffApprovals:markSeen", "settings/guestDocumentScanStats:record", "settings/howTo:used",
  "visits/files:open", "visits/health:open", "visits/resultPage:markOpened",
]);

/**
 * The app's Convex client. Convex gives every list on screen a number of its own (`paginationOpts.id`), so the same first
 * page asked twice is two questions, and one held open after its page closed never answers the next. Here they all share
 * one number. A list that starts while the shared page is failing (its place in the data is gone, or the person tries again)
 * asks under its own number, as in the plain client: the shared one would answer with the old error.
 * It also knows whether a save is waiting, for the line that says there is no connection (components/global/ConnectionStrip).
 */
export class SharedPagesClient extends ConvexReactClient {
  /** What a person saved and the server has not answered yet. Without a connection it waits here, and goes when the line is back. */
  savesWaiting = 0;

  override mutation: ConvexReactClient["mutation"] = (mutation, ...rest) => {
    const sent = super.mutation(mutation, ...rest);
    if (BY_ITSELF.has(getFunctionName(mutation))) return sent;
    this.savesWaiting++;
    const answered = () => { this.savesWaiting--; };
    sent.then(answered, answered);
    return sent;
  };

  /**
   * Which number each page on screen was asked under. Convex looks a page up again on every draw, so the choice is made
   * once: a page that asked under the shared number and then fails must find that error there, or it would load forever.
   */
  private asked = new Map<string, { alone: boolean; watched: number }>();

  override watchQuery: ConvexReactClient["watchQuery"] = (query, ...rest) => {
    const [args, options] = rest as [{ paginationOpts?: { id?: unknown } } | undefined, unknown];
    const own = args?.paginationOpts;
    if (typeof own?.id !== "number" || own.id === SHARED_PAGES) return super.watchQuery(query, ...rest);
    const shared = super.watchQuery(query, ...[{ ...args, paginationOpts: { ...own, id: SHARED_PAGES } }, options] as unknown as typeof rest);
    const key = `${getFunctionName(query)} ${JSON.stringify(own)}`, asked = this.asked.get(key) ?? { alone: hasFailed(shared), watched: 0 };
    this.asked.set(key, asked);
    const watch = asked.alone ? super.watchQuery(query, ...rest) : shared;
    return {
      ...watch,
      onUpdate: (callback) => {
        const stop = watch.onUpdate(callback);
        this.asked.set(key, asked);
        asked.watched++;
        return () => {
          stop();
          // A list that closed for good never comes back under its number.
          if (--asked.watched === 0) this.asked.delete(key);
        };
      },
    };
  };
}

function hasFailed(watch: { localQueryResult: () => unknown }) {
  try {
    watch.localQueryResult();
    return false;
  } catch {
    return true;
  }
}
