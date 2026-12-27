import { refusalData } from "@/shared/format/errors";
import type { AskAiRefusal } from "./ask-ai-types";

/** What a failed call tells the card: the server's refusal code (`refuse(code, …)`) when it gave one, else nothing to word. */
export function refusalOf(error: unknown): AskAiRefusal | null {
  const data = refusalData(error);
  if (!data || typeof data.code !== "string") return null;
  const { from, to, count, times } = data;
  const details = {
    ...(typeof from === "string" && typeof to === "string" ? { from, to } : {}),
    ...(typeof count === "number" ? { count } : {}),
    ...(typeof times === "string" ? { times } : {}),
  };
  return { reasonKey: data.code, ...(Object.keys(details).length ? { details } : {}) };
}
