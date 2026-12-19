import type { UndoRefusal } from "convex/shared/staffTasks";
import type { Id } from "convex/_generated/dataModel";
import type { AskAiChange } from "@/components/admin/ask-ai/ask-ai-types";

/** What the server's `get` and `recent` send for a page-model change (the shape convex/concierge/staffTasks/changes.ts returns). */
export function serverView(change: AskAiChange) {
  const line = change.undo.kind === "reverse" ? { type: "undoable" as const } : change.undo.kind === "until" ? { type: "until" as const, at: change.undo.until } : { type: "irreversible" as const };
  return {
    _id: change.id as Id<"staffTaskChanges">, _creationTime: change.createdAt,
    threadId: undefined, replacedBy: undefined, editedFrom: undefined,
    kind: change.kind, op: change.op, source: change.source,
    card: { rows: [...change.rows, ...(change.typed ? [{ label: change.typed.fieldKey, value: { type: "text" as const, text: change.typed.expected } }] : [])], undo: line, ...(change.typed ? { typedLabel: change.typed.fieldKey } : {}) },
    status: change.status, createdAt: change.createdAt, expiresAt: change.expiresAt,
    claimedAt: change.claimedAt ?? undefined, resolvedAt: change.resolvedAt ?? undefined,
    refusal: change.refusal?.reasonKey, cancelReason: change.cancelReason ?? undefined,
    outcome: { kind: "shown" as const, at: change.createdAt },
    result: change.result ? { rows: [...change.result] } : undefined,
    progress: change.progress ? { step: 1, updatedAt: change.progressAt ?? 0, rows: [...change.progress] } : undefined,
    undoOf: (change.undoOf ?? undefined) as Id<"staffTaskChanges"> | undefined,
    undoneBy: (change.undoneBy ?? undefined) as Id<"staffTaskChanges"> | undefined,
    requesterEmail: change.requesterName, mine: change.mine,
    undo: change.undoable ? { ok: true as const } : { ok: false as const, reason: (change.undoRefusal?.reasonKey ?? "not_done") as UndoRefusal },
  };
}
