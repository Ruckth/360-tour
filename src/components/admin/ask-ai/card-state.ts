import { CHANGE_TTL_MS, shownStatus, type UndoRole } from "convex/shared/staffTasks";
import type { AskAiChange } from "./ask-ai-types";

/**
 * The card's states, named like the AI SDK's tool-call states (approval-requested, output-available,
 * output-denied, output-error) plus ours. The database keeps its own short statuses.
 */
export type CardState =
  | "approval-requested"
  | "running"
  | "output-available"
  | "output-denied"
  | "output-error"
  | "expired"
  | "replaced"
  | "stale"
  | "undone"
  | "put-back";

/**
 * The status the server would show for this change right now (`shownStatus`): a pending card past its time is
 * expired, a running one with no news for 15 minutes failed, a confirmed one that was undone is undone, unless a
 * redo later put its effect back (put back).
 */
export function cardStateOf(change: AskAiChange, now: number): CardState {
  const status = shownStatus({
    status: change.status,
    expiresAt: change.expiresAt,
    claimedAt: change.claimedAt ?? undefined,
    progress: change.progressAt === null ? undefined : { updatedAt: change.progressAt },
    undoneBy: change.undoneBy ?? undefined,
  }, change.undoChain, now);
  switch (status) {
    case "pending": return "approval-requested";
    case "running": return "running";
    case "confirmed": return "output-available";
    case "undone": return "undone";
    case "put_back": return "put-back";
    case "cancelled": return "output-denied";
    case "failed": return "output-error";
    case "expired": return "expired";
    case "replaced": return "replaced";
    case "stale": return "stale";
  }
}

const NEVER_RAN: ReadonlySet<CardState> = new Set<CardState>(["output-denied", "expired", "replaced", "stale", "output-error"]);

/** Whether nothing was run: a failed change that had started may have changed some records. */
export function neverRan(change: AskAiChange, state: CardState): boolean {
  return NEVER_RAN.has(state) && !(state === "output-error" && change.claimedAt !== null);
}

/** Whole minutes left before a pending card expires: at least 1 while it is open, and never more than the card's lifetime. */
export function minutesLeft(change: AskAiChange, now: number): number {
  return Math.min(CHANGE_TTL_MS / 60_000, Math.max(1, Math.ceil((change.expiresAt - now) / 60_000)));
}

/**
 * The change to open from an undone or put-back one: the newest undo or redo after it, with its role and the link's
 * label key ("Show the undo" or "Show the redo"); null when nothing undid it.
 */
export function newestLink(change: AskAiChange): { changeId: string; role: UndoRole; labelKey: "recent.showUndo" | "recent.showRedo" } | null {
  const latest = change.undoChain.latest ?? (change.undoneBy ? { changeId: change.undoneBy, role: "undo" as const } : null);
  return latest && { ...latest, labelKey: latest.role === "redo" ? "recent.showRedo" : "recent.showUndo" };
}

/** Whether this card is an undo or a redo (an undo of an undo), or null for a forward change. */
export function undoRoleOf(change: AskAiChange): UndoRole | null {
  return change.undoChain.role ?? (change.undoOf ? "undo" : null);
}
