import type { Id } from "convex/_generated/dataModel";

type LineId = Id<"stockCountLines">;
type SessionId = Id<"stockCountSessions">;

/**
 * A count waiting on this phone: the text the counter typed, the line revision it was typed against,
 * and its client key, made once and kept for every resend (the server's dedupe makes a resend
 * harmless). `seq` keeps the order they were typed in. `sent`: it went out at least once, so the server
 * may already hold its key and its details can't change. Only the counter's own numbers are kept;
 * nothing else about the line, and a blind round's system numbers never reach the phone at all.
 */
export type OutboxEntry = { lineId: LineId; text: string; base: number; key: string; seq: number; matchSystem?: true; sent?: true };

const PREFIX = "stock.countOutbox";
// Where storage is unavailable (private mode, quota), the outbox lives for this page only, as pay-desk's `stored`.
const memory = new Map<string, string>();
// Rounds this page saw posting, posted or cancelled: their outbox is never read or written again.
const closed = new Set<string>();

const storageKey = (sessionId: SessionId, staff: string | null) => `${PREFIX}:${sessionId}:${(staff ?? "me").toLowerCase()}`;

function read(key: string) {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return memory.get(key) ?? null;
  }
}

/** False when storage refused the write and it lives in this page's memory only. */
function write(key: string, value: string | null) {
  try {
    if (value === null) window.localStorage.removeItem(key);
    else window.localStorage.setItem(key, value);
    return true;
  } catch {
    if (value === null) memory.delete(key);
    else memory.set(key, value);
    return false;
  }
}

const isEntry = (value: unknown): value is OutboxEntry => {
  const entry = value as Partial<OutboxEntry> | null;
  return typeof entry?.lineId === "string" && typeof entry.text === "string" && typeof entry.key === "string"
    && Number.isSafeInteger(entry.base) && Number.isSafeInteger(entry.seq);
};

/** Exactly what is stored: the entry's own fields, nothing the caller happened to carry. */
const stripped = ({ lineId, text, base, key, seq, matchSystem, sent }: OutboxEntry): OutboxEntry => ({
  lineId, text, base, key, seq, ...(matchSystem ? { matchSystem } : {}), ...(sent ? { sent } : {}),
});

/** This staff member's counts waiting on this phone for a round, oldest first. */
export function loadOutbox(sessionId: SessionId, staff: string | null): OutboxEntry[] {
  const key = storageKey(sessionId, staff);
  const raw = closed.has(key) ? null : read(key);
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter(isEntry).map(stripped).sort((a, b) => a.seq - b.seq) : [];
  } catch {
    return [];
  }
}

/**
 * Keeps the entries on this phone. False when they live in this page's memory only (storage refused
 * them), so leaving the page would lose them. A closed round keeps nothing, and loses nothing by it.
 */
export function saveOutbox(sessionId: SessionId, staff: string | null, entries: readonly OutboxEntry[]) {
  const key = storageKey(sessionId, staff);
  if (closed.has(key)) return true;
  return write(key, entries.length ? JSON.stringify(entries.map(stripped)) : null) || entries.length === 0;
}

/**
 * A round that takes no more counts (posting, posted, cancelled): nothing kept on this phone is
 * replayed into it after a reload, and nothing is kept for it again. Counts already on screen stay
 * there, so a count the round didn't take is still shown until the counter has seen it.
 */
export function clearOutbox(sessionId: SessionId, staff: string | null) {
  const key = storageKey(sessionId, staff);
  closed.add(key);
  write(key, null);
}

/**
 * "All lots match" saves the line's balance at the moment the save lands. That is the number the
 * counter saw only while the screen is live and the save goes out at once. A match that hasn't gone
 * out while the phone is offline (tapped offline, still waiting when the connection dropped, or back
 * from storage after a reload) is kept as the number shown, like any typed count: the balance when it
 * finally lands is a number nobody saw, and it would hide a real difference the review should show.
 * A match already sent keeps its details, because the server may hold its key.
 */
export function asShown<T extends { matchSystem?: boolean; sent?: boolean }>(entry: T): T {
  if (!entry.matchSystem || entry.sent) return entry;
  const shown = { ...entry };
  delete shown.matchSystem;
  return shown;
}

/**
 * Splits what the phone kept into a draft per line (its newest number) and the saves to send again
 * first: an older number that was on its way when a newer one was typed. It goes out with its own key,
 * and the newer number then builds on the revision it returns, so a counter never conflicts with
 * their own save.
 */
export function restoreOutbox(entries: readonly OutboxEntry[]) {
  const drafts = new Map<LineId, OutboxEntry>();
  const due = new Map<LineId, OutboxEntry>();
  for (const entry of [...entries].sort((a, b) => a.seq - b.seq)) {
    const older = drafts.get(entry.lineId);
    if (older) due.set(entry.lineId, older);
    drafts.set(entry.lineId, asShown(entry));
  }
  return { drafts, due };
}
