import type { Id } from "convex/_generated/dataModel";

/** What was last offered in a chat. No words and no guest: a massage, for how many, and the times. */
export type ChatOffer = { serviceId: Id<"services">; durationMin: number; people: number; from: string; starts: number[] };

const KEY = "admin.chat.freeTimes", KEPT = 50;
type Saved = Record<string, ChatOffer>;

function read(now: number): Saved {
  try {
    const saved: unknown = JSON.parse(window.localStorage.getItem(KEY) ?? "{}");
    if (!saved || typeof saved !== "object") return {};
    return Object.fromEntries(Object.entries(saved as Saved).filter(([, offer]) => offer && typeof offer.serviceId === "string" && Array.isArray(offer.starts) && offer.starts.some((start) => start > now)));
  } catch {
    return {};
  }
}

/** The offer of this chat with its times still ahead, if there is one: once the guest answers, it is there to book from. */
export function readOffer(sessionId: string, now = Date.now()): ChatOffer | undefined {
  const offer = read(now)[sessionId];
  return offer && { ...offer, starts: offer.starts.filter((start) => start > now) };
}

export function keepOffer(sessionId: string, offer: ChatOffer, now = Date.now()) {
  try {
    const others = Object.entries(read(now)).filter(([id]) => id !== sessionId);
    window.localStorage.setItem(KEY, JSON.stringify(Object.fromEntries([...others.slice(1 - KEPT), [sessionId, offer]])));
  } catch {
    // Private mode or full storage: the times are chosen again.
  }
}
