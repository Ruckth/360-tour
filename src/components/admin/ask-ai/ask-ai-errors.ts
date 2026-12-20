import { refusalData } from "@/shared/format/errors";
import type { AskAiRefusal } from "./ask-ai-types";

/** What a failed call tells the card: the server's refusal code (`refuse(code, …)`) when it gave one, else nothing to word. */
export function refusalOf(error: unknown): AskAiRefusal | null {
  const data = refusalData(error);
  return data && typeof data.code === "string" ? { reasonKey: data.code } : null;
}
