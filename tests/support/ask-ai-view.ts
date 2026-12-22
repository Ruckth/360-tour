import type { Id } from "convex/_generated/dataModel";
import { UNDO_WINDOW_MS } from "convex/shared/staffTasks";
import type { AskAiChange } from "@/components/admin/ask-ai/ask-ai-types";

/** What the server's `get` and `recent` send for a page-model change (the shape convex/concierge/staffTasks/changes.ts returns). */
export function serverView(change: AskAiChange) {
  const line = change.undo.kind === "reverse" ? { type: "undoable" as const } : change.undo.kind === "until" ? { type: "until" as const, at: change.undo.until } : { type: "irreversible" as const };
  return {
    _id: change.id as Id<"staffTaskChanges">, _creationTime: change.createdAt,
    threadId: (change.threadId ?? undefined) as Id<"staffAssistantThreads"> | undefined, replacedBy: undefined, editedFrom: undefined,
    kind: change.kind, op: change.op, source: change.source,
    card: { rows: [...change.rows], undo: line, ...(change.typed ? { typedLabel: change.typed.fieldKey } : {}) },
    args: change.args as Record<string, string | number | boolean | null | (string | number)[]> | null,
    typed: change.typed ? { labelKey: change.typed.fieldKey, expected: change.typed.expected, ...(change.typed.hideHint ? { hideHint: true as const } : {}) } : null,
    status: change.status, createdAt: change.createdAt, expiresAt: change.expiresAt,
    claimedAt: change.claimedAt ?? undefined, resolvedAt: resolvedAtFor(change),
    refusal: change.refusal?.reasonKey, cancelReason: change.cancelReason ?? undefined,
    outcome: { kind: "shown" as const, at: change.createdAt },
    result: change.result ? { rows: [...change.result] } : undefined,
    progress: change.progress ? { step: 1, updatedAt: change.progressAt ?? 0, rows: [...change.progress] } : undefined,
    undoOf: (change.undoOf ?? undefined) as Id<"staffTaskChanges"> | undefined,
    undoneBy: (change.undoneBy ?? undefined) as Id<"staffTaskChanges"> | undefined,
    requesterName: change.requesterName, mine: change.mine,
    undoChain: change.undoChain.latest
      ? { ...change.undoChain, latest: { ...change.undoChain.latest, changeId: change.undoChain.latest.changeId as Id<"staffTaskChanges"> } }
      : { role: change.undoChain.role, latest: null, inPlace: change.undoChain.inPlace },
    // The payload's presence and time limit, which the page runs through the shared undo rule (see resolvedAtFor):
    // "window_closed" is the change's own time limit, ended at the time the page model gives the change.
    undo: change.undoable ? (change.undo.kind === "until" ? { until: change.undo.until } : {})
      : closedBy(change) === "window_closed" ? { until: change.resolvedAt ?? 1 }
        : closedBy(change) === "window_passed" ? {} : null,
  };
}

const closedBy = (change: AskAiChange) => (change.undoable ? null : change.undoRefusal?.reasonKey);

/**
 * When the change ran, as the shared undo rule reads it. Refused for its 30 days ("window_passed"), it ran that long
 * before the time the page model gives it; refused for its own time limit ("window_closed"), a moment before that
 * limit ended. Any other change keeps its own time.
 */
function resolvedAtFor(change: AskAiChange) {
  if (change.resolvedAt === null) return undefined;
  const by = closedBy(change);
  return by === "window_passed" ? change.resolvedAt - UNDO_WINDOW_MS - 1 : by === "window_closed" ? change.resolvedAt - 1 : change.resolvedAt;
}
