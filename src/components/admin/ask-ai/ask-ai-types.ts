import type { Href } from "@/platform/href";

/*
 * What the Ask AI page shows. A card arrives from the server as label KEYS plus typed values, never English
 * sentences: the browser words them in the viewer's language (Commerce.assistant.*, src/lib/ask-ai/card-format.ts).
 * use-ask-ai.ts maps the backend's change rows onto these types; everything else in this folder is prop-driven.
 */

/** One typed value on a card row. The server decides what it is; the browser decides how it reads. */
export type CardValue =
  | { type: "text"; text: string }
  | { type: "sku"; sku: string | null }
  | { type: "method"; method: "fifo" | "average" }
  /** A resort business date, `YYYY-MM-DD`. */
  | { type: "date"; date: string }
  /** An instant, shown in resort (Bangkok) time. */
  | { type: "instant"; at: number }
  /** Integer satang. */
  | { type: "money"; satang: number }
  /** `capped`: "at least this many" ("500+"). `unit` names the thing counted (Commerce.assistant.values.count.<unit>). */
  | { type: "count"; count: number; capped?: boolean; unit?: string }
  /** One of the server's named states ("inboundOn"), worded by Commerce.assistant.values.choice.<key>. */
  | { type: "choice"; key: string };

/** A before → after row (`before` and `after`), or a plain row (`value`). `labelKey` names it: Commerce.assistant.rows.<labelKey>. */
export type CardRow = { labelKey: string; value?: CardValue; before?: CardValue; after?: CardValue };

export type ChangeOp = "create" | "update" | "delete" | "run";
export type ChangeImpact = "normal" | "high";

/** The database's statuses. The card shows `CardState`, which also folds in the clock and Undo. */
export type ChangeStatus = "pending" | "running" | "confirmed" | "cancelled" | "expired" | "stale" | "refused" | "failed" | "replaced";

/** How a task can be taken back: always (while unchanged), until a moment, or not at all, with the reason. */
export type UndoPolicy =
  | { kind: "reverse" }
  | { kind: "until"; until: number }
  | { kind: "none"; reasonKey: string };

/** A refusal the server explained: the words' key, and where to go to fix it by hand. */
export type AskAiRefusal = { reasonKey: string; openRecord?: Href };

export type AskAiChange = {
  id: string;
  /** The task: Commerce.assistant.taskInfo.<kind>. */
  kind: string;
  op: ChangeOp;
  impact: ChangeImpact;
  status: ChangeStatus;
  rows: readonly CardRow[];
  createdAt: number;
  expiresAt: number;
  /** When it was confirmed, cancelled, or refused. */
  resolvedAt: number | null;
  requesterName: string;
  /** Prepared by the person looking at it. */
  mine: boolean;
  source: "menu" | "chat";
  /** The change this one undoes. */
  undoOf: string | null;
  /** The change that undid this one. */
  undoneBy: string | null;
  undo: UndoPolicy;
  /** Whether this person may undo it now (the server's `undoEligibility`), and why not when they may not. */
  undoable: boolean;
  undoRefusal: AskAiRefusal | null;
  cancelReason: string | null;
  /** Why a stale, refused or failed change was not run. */
  refusal: AskAiRefusal | null;
  /** High impact: the value to type before Confirm turns on. `fieldKey` names it: Commerce.assistant.typedFields.<fieldKey>. */
  typed: { fieldKey: string; expected: string } | null;
  /** Work done in batches ("resumed 13 of 37"). */
  progress: { done: number; total: number } | null;
  /** What it was asked with: Edit and Ask again prepare a new card from it. */
  args: unknown;
};

/** A task this person may use, from the server. */
export type AskAiTask = {
  kind: string;
  op: ChangeOp;
  impact: ChangeImpact;
  undo: UndoPolicy["kind"];
  ownerOnly: boolean;
};
