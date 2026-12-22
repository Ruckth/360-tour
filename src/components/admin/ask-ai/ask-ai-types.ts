import type { CardRow, CardValue, StaffTaskOp, StaffTaskStatus, UndoChain } from "convex/shared/staffTasks";

/*
 * What the Ask AI page shows. A card arrives from the server as label KEYS plus typed values, never English
 * sentences: the browser words them in the viewer's language (Commerce.assistant.*, src/lib/ask-ai/card-format.ts).
 * use-ask-ai.ts maps the backend's change rows onto these types; everything else in this folder is prop-driven.
 * Rows and values are the server's own shapes (convex/shared/staffTasks.ts).
 */

export type { CardRow, CardValue };

type ChangeOp = StaffTaskOp;
type ChangeImpact = "normal" | "high";

/** The database's statuses. The card shows `CardState`, which also folds in the clock and Undo. */
export type ChangeStatus = StaffTaskStatus;

/** How a task can be taken back: always (while unchanged), until a moment, or not at all. */
export type UndoPolicy =
  | { kind: "reverse" }
  | { kind: "until"; until: number }
  | { kind: "none" };

/** A refusal the server explained: the reason's key (`Commerce.assistant.reasons.<key>`). */
/** `details`: what the server names about a clash (the nights taken, or how many appointments). */
export type AskAiRefusal = { reasonKey: string; details?: { from?: string; to?: string; count?: number } };

export type AskAiChange = {
  id: string;
  /** The task: Commerce.assistant.taskInfo.<kind>. */
  kind: string;
  op: ChangeOp;
  impact: ChangeImpact;
  status: ChangeStatus;
  rows: readonly CardRow[];
  /** What it did, once it ran. */
  result: readonly CardRow[] | null;
  /** What a long task has done so far, while it runs. */
  progress: readonly CardRow[] | null;
  createdAt: number;
  expiresAt: number;
  /** When Confirm started it; null when it never started. */
  claimedAt: number | null;
  /** When a running task last reported progress. */
  progressAt: number | null;
  /** When it was confirmed, cancelled, expired or stopped. */
  resolvedAt: number | null;
  /** Who asked (their display name); null when the server does not know it. */
  requesterName: string | null;
  /** Prepared by the person looking at it. */
  mine: boolean;
  source: "menu" | "assistant";
  /** The change this one undoes. */
  undoOf: string | null;
  /** The change that undid this one. */
  undoneBy: string | null;
  /**
   * Its undo chain (the server's shared undoChainState): its own role (null, or an undo / a redo card), the newest
   * undo or redo after it, and whether its effect is in place. A change a redo put back reads "Put back", not "Undone".
   */
  undoChain: UndoChain;
  undo: UndoPolicy;
  /** Whether this person may undo it now (the server's `undoEligibility`), and why not when they may not. */
  undoable: boolean;
  undoRefusal: AskAiRefusal | null;
  cancelReason: string | null;
  /** Why an expired, stale or failed change did not run (or stopped). */
  refusal: AskAiRefusal | null;
  /** High impact: the value to type before Confirm turns on. `fieldKey` is the row's label: its words are Commerce.assistant.rows.<fieldKey>. */
  typed: { fieldKey: string; expected: string; hideHint?: boolean } | null;
  /** What it was asked with (null on an undo card): Edit and Ask again pre-fill from it. */
  args: unknown;
  /** The Ask AI chat it belongs to; null (or absent) when it is in none. */
  threadId?: string | null;
};

/** A task this person may use, from the server. */
export type AskAiTask = {
  kind: string;
  op: ChangeOp;
  impact: ChangeImpact;
  undo: "reverse" | "none";
  ownerOnly: boolean;
  typedField: string | null;
};
