import { refusalData } from "@/shared/format/errors";
import type { AskAiRefusal } from "./ask-ai-types";

/** A call the server refused, with the reason's key. */
export class AskAiError extends Error {
  readonly reasonKey: string | null;
  constructor(refusal: { reasonKey?: string | null } = {}) {
    super(refusal.reasonKey ?? "ask-ai");
    this.name = "AskAiError";
    this.reasonKey = refusal.reasonKey ?? null;
  }
}

/** What a failed call tells the card: the server's refusal code (`refuse(code, …)`) when it gave one, else nothing to word. */
export function refusalOf(error: unknown): AskAiRefusal | null {
  if (error instanceof AskAiError) return error.reasonKey ? { reasonKey: error.reasonKey } : null;
  const data = refusalData(error);
  return data && typeof data.code === "string" ? { reasonKey: data.code } : null;
}
