import type { AskAiChange } from "./ask-ai-types";
import type { ChatMessage } from "./use-ask-ai-chat";

/** One row of a chat: a message, or a card made in the chat. */
export type ChatItem =
  | { type: "message"; message: ChatMessage }
  | { type: "card"; change: AskAiChange; fromMenu: boolean };

/**
 * A thread's messages and cards in reading order. A card an AI reply names sits right under that reply; any other card
 * (from the Tasks menu, or one whose reply is older than the messages shown) sits at the moment it was made.
 */
export function chatTimeline(messages: readonly ChatMessage[], changes: readonly AskAiChange[]): ChatItem[] {
  const byId = new Map(changes.map((change) => [change.id, change]));
  const linked = new Map<string, AskAiChange>();
  const placed = new Set<AskAiChange>();
  for (const message of messages) {
    const change = message.changeId ? byId.get(message.changeId) : undefined;
    if (!change || placed.has(change)) continue;
    linked.set(message.id, change);
    placed.add(change);
  }
  const loose = changes.filter((change) => !placed.has(change)).sort((a, b) => a.createdAt - b.createdAt);

  const items: ChatItem[] = [];
  const card = (change: AskAiChange): ChatItem => ({ type: "card", change, fromMenu: change.source === "menu" && change.undoOf === null });
  let next = 0;
  for (const message of messages) {
    while (next < loose.length && loose[next].createdAt < message.createdAt) items.push(card(loose[next++]));
    items.push({ type: "message", message });
    const own = linked.get(message.id);
    if (own) items.push(card(own));
  }
  while (next < loose.length) items.push(card(loose[next++]));
  return items;
}

/** The quick replies to show: the newest message's, when it is the AI asking and no reply is on its way. */
export function openChoices(messages: readonly ChatMessage[], pending: boolean): readonly string[] {
  const last = messages.at(-1);
  return !pending && last?.role === "assistant" && last.choices ? last.choices : [];
}
