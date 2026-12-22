import type { Id } from "convex/_generated/dataModel";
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
    claimedAt: change.claimedAt ?? undefined, resolvedAt: change.resolvedAt ?? undefined,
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
    // The payload's presence and time limit, which the page runs through the shared undo rule (a refusal of "window_passed" is a limit already past).
    undo: change.undoable ? (change.undo.kind === "until" ? { until: change.undo.until } : {})
      : change.undoRefusal?.reasonKey === "window_passed" ? { until: 1 } : null,
  };
}
