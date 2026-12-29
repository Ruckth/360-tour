import type { ChatActionCard, ChatActionHint } from "@/lib/chat/action-card";
import type { ChatSuggestionCandidate } from "@/lib/chat/suggestions";
import type { PayCardItem } from "convex/shared/replyCards";

export type ChatMessage = {
  id?: string;
  role: "user" | "assistant";
  content: string;
  action?: ChatActionHint;
  /** Things to pay under a reply, each with its button. */
  payCard?: PayCardItem[];
  /** The guest's own message, shown before the server has it. */
  sending?: boolean;
  /** Accepted handoff: the neutral "we'll ask the right person…" notice shown after this guest message. */
  staffReplyNotice?: string;
};
export type ChatSuggestion = ChatSuggestionCandidate & {
  source: "static";
};
export type ChatMessageActionCard = ChatActionCard;
