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
  | "refused"
  | "undone";

/** A pending card past its time reads as expired even before the server marks it. */
export function cardStateOf(change: AskAiChange, now: number): CardState {
  switch (change.status) {
    case "pending": return now >= change.expiresAt ? "expired" : "approval-requested";
    case "running": return "running";
    case "confirmed": return change.undoneBy ? "undone" : "output-available";
    case "cancelled": return "output-denied";
    case "failed": return "output-error";
    case "expired": return "expired";
    case "replaced": return "replaced";
    case "stale": return "stale";
    case "refused": return "refused";
  }
}

/** The states in which nothing was run, so the footer says so instead of hinting at Undo. */
export const NEVER_RAN: ReadonlySet<CardState> = new Set<CardState>(["output-denied", "expired", "replaced", "stale", "refused", "output-error"]);

/** Whole minutes left before a pending card expires, at least 1 while it is still open. */
export function minutesLeft(change: AskAiChange, now: number): number {
  return Math.max(1, Math.ceil((change.expiresAt - now) / 60_000));
}
