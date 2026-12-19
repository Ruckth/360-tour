import type { Href } from "@/platform/href";
import { refusalData } from "@/shared/format/errors";
import type { AskAiRefusal } from "./ask-ai-types";

/** A call the server refused, with the reason's key and, when it has one, the record to fix by hand. */
export class AskAiError extends Error {
  readonly reasonKey: string | null;
  readonly openRecord: Href | null;
  constructor(refusal: { reasonKey?: string | null; openRecord?: Href | null } = {}) {
    super(refusal.reasonKey ?? "ask-ai");
    this.name = "AskAiError";
    this.reasonKey = refusal.reasonKey ?? null;
    this.openRecord = refusal.openRecord ?? null;
  }
}

/** What a failed call tells the card: a reason key when the server gave one, else nothing to word. */
export function refusalOf(error: unknown): AskAiRefusal | null {
  if (error instanceof AskAiError) return error.reasonKey ? { reasonKey: error.reasonKey, ...(error.openRecord ? { openRecord: error.openRecord } : {}) } : null;
  const data = refusalData(error);
  return data && typeof data.reason === "string" ? { reasonKey: data.reason } : null;
}
