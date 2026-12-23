import type { Id } from "convex/_generated/dataModel";
import { useCallback, useSyncExternalStore } from "react";

type LineId = Id<"stockCountLines">;
type SessionId = Id<"stockCountSessions">;

/**
 * What the server said about a count that the counter hasn't seen yet: someone else's count first, or why it
 * took none. `unsure`: the count went out before and may have landed, though this answer says it wasn't taken.
 */
type OutboxAnswer =
  | {
    kind: "conflict"; revision: number; theirs: { countedQty: number | null; byLabel: string | null; at: number | null };
    /** The choice last sent on this card, with its client key: the same choice tapped again resends that key. */
    attempt?: ConflictAttempt;
  }
  | { kind: "refused"; code: string; message: string; unsure?: true };
export type ConflictAttempt = { choice: "add" | "use" | "keep"; key: string };

/**
 * A count waiting on this phone: the text the counter typed, the line revision it was typed against,
 * and its client key, made once and kept for every resend (the server's dedupe makes a resend
 * harmless). `seq` keeps the order they were typed in. `sent`: it went out at least once, so the server
 * may already hold its key and its details can't change. `answer`: the server answered with a conflict
 * or a refusal, kept until the counter has settled or seen it, even when it came back after they left.
 * Only the counter's own numbers are kept; a blind round's system numbers never reach the phone at all.
 */
export type OutboxEntry = { lineId: LineId; text: string; base: number; key: string; seq: number; matchSystem?: true; clear?: true; sent?: true; answer?: OutboxAnswer };

const PREFIX = "stock.countOutbox";
// Kept counts for a round nobody has touched on this phone for this long are dropped.
const KEEP_DAYS = 30;
// A sheet lock's lease (count-sheet-lock.ts) left by a tab that closed without letting go, after this long.
const LEASE_PREFIX = "stock.countSheet";
const LEASE_KEEP_MS = 86_400_000;
// Where storage is unavailable (private mode, quota), the outbox lives for this page only, as pay-desk's `stored`.
const memory = new Map<string, string>();
// Rounds this page saw posting, posted or cancelled: their outbox is never read or written again.
const closed = new Set<string>();

/** Who the outbox belongs to, without the email itself in storage. The client key is what the server dedupes on. */
function staffTag(staff: string | null) {
  if (!staff) return "me";
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (const char of staff.toLowerCase()) {
    const code = char.codePointAt(0)!;
    h1 = Math.imul(h1 ^ code, 2654435761);
    h2 = Math.imul(h2 ^ code, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
}

const storageKey = (sessionId: SessionId, staff: string | null) => `${PREFIX}:${sessionId}:${staffTag(staff)}`;
/** The lock one sheet holds for a round and staff member on this phone (count-sheet-lock.ts). */
export const sheetLockName = (sessionId: SessionId, staff: string | null) => `${LEASE_PREFIX}:${sessionId}:${staffTag(staff)}`;

function read(key: string) {
  try {
    return window.localStorage.getItem(key) ?? memory.get(key) ?? null;
  } catch {
    return memory.get(key) ?? null;
  }
}

/** False when storage refused the write and it lives in this page's memory only. */
function write(key: string, value: string | null) {
  try {
    if (value === null) window.localStorage.removeItem(key);
    else window.localStorage.setItem(key, value);
    memory.delete(key);
    return true;
  } catch {
    // Storage never keeps a set older than this page's: a reload would bring back numbers typed over. With the
    // old set gone there may be room again, so it tries once more before the set lives in this page only.
    try {
      window.localStorage.removeItem(key);
      if (value !== null) {
        window.localStorage.setItem(key, value);
        memory.delete(key);
        return true;
      }
    } catch {
      // Still full, or storage is unavailable altogether.
    }
    if (value === null) memory.delete(key);
    else memory.set(key, value);
    return false;
  }
}

const isCount = (value: unknown) => value === null || Number.isSafeInteger(value);
const isAnswer = (value: unknown): value is OutboxAnswer => {
  const answer = value as Partial<Record<string, unknown>> | null;
  if (answer?.kind === "refused") {
    return typeof answer.code === "string" && typeof answer.message === "string" && (answer.unsure === undefined || answer.unsure === true);
  }
  const theirs = answer?.theirs as Partial<Record<string, unknown>> | null | undefined;
  const attempt = answer?.attempt as Partial<Record<string, unknown>> | undefined;
  return answer?.kind === "conflict" && Number.isSafeInteger(answer.revision) && isCount(theirs?.countedQty)
    && (theirs?.byLabel === null || typeof theirs?.byLabel === "string") && isCount(theirs?.at)
    && (attempt === undefined || (["add", "use", "keep"].includes(attempt?.choice as string) && typeof attempt?.key === "string"));
};
const isEntry = (value: unknown): value is OutboxEntry => {
  const entry = value as Partial<OutboxEntry> | null;
  return typeof entry?.lineId === "string" && typeof entry.text === "string" && typeof entry.key === "string"
    && Number.isSafeInteger(entry.base) && Number.isSafeInteger(entry.seq) && (entry.answer === undefined || isAnswer(entry.answer));
};

/** Exactly what is stored: the entry's own fields, nothing the caller happened to carry. */
const stripped = ({ lineId, text, base, key, seq, matchSystem, clear, sent, answer }: OutboxEntry): OutboxEntry => ({
  lineId, text, base, key, seq, ...(matchSystem ? { matchSystem } : {}), ...(clear ? { clear } : {}), ...(sent ? { sent } : {}), ...(answer ? { answer } : {}),
});

/**
 * A taken-back count is stored with no text. A tab still running the version before `clear` reads the same storage:
 * it would drop the flag and save the empty text as a count of 0, but an entry without a text it leaves out.
 */
const toStored = (entry: OutboxEntry) => (entry.clear ? { ...entry, text: null } : entry);
const fromStored = (value: unknown): unknown => {
  const entry = value as { clear?: unknown; text?: unknown } | null;
  return entry?.clear === true && entry.text === null ? { ...entry, text: "" } : value;
};

/** What the phone keeps for a round: when it was written, the token of the sheet holding it (`holder`), and the counts. */
type Kept = { at: number; holder?: string; entries: OutboxEntry[] };

function parse(raw: string | null): Kept | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as { at?: unknown; holder?: unknown; entries?: unknown } | null;
    if (!parsed || !Array.isArray(parsed.entries) || typeof parsed.at !== "number") return null;
    return {
      at: parsed.at, ...(typeof parsed.holder === "string" ? { holder: parsed.holder } : {}),
      entries: parsed.entries.map(fromStored).filter(isEntry).map(stripped).sort((a, b) => a.seq - b.seq),
    };
  } catch {
    return null;
  }
}

/** When a sheet lease was last renewed; nothing for one that can't be read. */
function leaseAt(raw: string | null): unknown {
  try {
    return (JSON.parse(raw ?? "null") as { at?: unknown } | null)?.at;
  } catch {
    return undefined;
  }
}

let pruned = false;
/**
 * Once a page: drops what this phone kept for rounds untouched for 30 days, and anything unreadable, and the
 * sheet leases of tabs that closed without letting go after a day, or that can't be read.
 */
function prune() {
  if (pruned) return;
  pruned = true;
  try {
    const keys = Array.from({ length: window.localStorage.length }, (_, index) => window.localStorage.key(index));
    for (const key of keys) {
      if (key?.startsWith(`${PREFIX}:`)) {
        const kept = parse(window.localStorage.getItem(key));
        if (!kept || kept.at < Date.now() - KEEP_DAYS * 86_400_000) window.localStorage.removeItem(key);
      } else if (key?.startsWith(`${LEASE_PREFIX}:`) && key.endsWith(":lease")) {
        const at = leaseAt(window.localStorage.getItem(key));
        if (typeof at !== "number" || Math.abs(Date.now() - at) > LEASE_KEEP_MS) window.localStorage.removeItem(key);
      }
    }
  } catch {
    // Storage is unavailable: what is left goes on the next page.
  }
}

const listeners = new Map<string, Set<() => void>>();
function notify(key: string) {
  for (const listener of listeners.get(key) ?? []) listener();
}
let listening = false;
/** Hears when the outbox of this round and staff member changes, on this page or in another tab. */
function subscribeOutbox(sessionId: SessionId, staff: string | null, listener: () => void) {
  const key = storageKey(sessionId, staff);
  if (!listening) {
    listening = true;
    window.addEventListener("storage", (event) => { if (event.key?.startsWith(`${PREFIX}:`)) notify(event.key); });
  }
  const set = listeners.get(key) ?? new Set();
  set.add(listener);
  listeners.set(key, set);
  return () => {
    set.delete(listener);
  };
}

/** This staff member's counts kept on this phone for a round, oldest first. */
export function loadOutbox(sessionId: SessionId, staff: string | null): OutboxEntry[] {
  prune();
  const key = storageKey(sessionId, staff);
  return closed.has(key) ? [] : parse(read(key))?.entries ?? [];
}

/** False when storage refused it and it lives in this page's memory only. A record with no holder and no counts is removed. */
const store = (key: string, entries: readonly OutboxEntry[], holder: string | undefined) => {
  const all = entries.map(stripped).sort((a, b) => a.seq - b.seq);
  const empty = !all.length && !holder;
  const kept = write(key, empty ? null : JSON.stringify({ at: Date.now(), ...(holder ? { holder } : {}), entries: all.map(toStored) })) || empty;
  notify(key);
  return kept;
};

/**
 * Where a write went: storage, this page only (storage refused it, so leaving the page would lose it), or
 * nowhere: another sheet took the round since (`taken`), and this one holds nothing now.
 */
export type OutboxWrite = "kept" | "page" | "taken";

/**
 * Keeps `entries` on this phone in place of what was kept. Only the sheet holding the round writes them: it
 * claims the record with its own token when it gets the lock (`claim`), and writes only while the record still
 * carries that token. A tab that lost the lock and hasn't heard yet writes nothing over the new holder's counts.
 * Without a `holder` (setting up a phone, in tests) it writes as given. A closed round keeps nothing, and loses
 * nothing by it.
 */
export function saveOutbox(sessionId: SessionId, staff: string | null, entries: readonly OutboxEntry[], holder?: string, claim = false): OutboxWrite {
  const key = storageKey(sessionId, staff);
  if (closed.has(key)) return "kept";
  if (holder && !claim && parse(read(key))?.holder !== holder) return "taken";
  return store(key, entries, holder) ? "kept" : "page";
}

/** The token of the sheet holding the round's outbox: `null` with nothing kept, `undefined` for a record no sheet claimed. */
function outboxHolder(sessionId: SessionId, staff: string | null): string | null | undefined {
  const key = storageKey(sessionId, staff);
  if (closed.has(key)) return undefined;
  const kept = parse(read(key));
  return kept ? kept.holder : null;
}

/** Whether the sheet with `holder` still holds the round's outbox (a closed round keeps none, so it does). */
export const holdsOutbox = (sessionId: SessionId, staff: string | null, holder: string) =>
  closed.has(storageKey(sessionId, staff)) || outboxHolder(sessionId, staff) === holder;

/**
 * Hears another tab change the round's outbox (`storage` events fire only in the other tabs), with who holds
 * it now (see `outboxHolder`). A closed round's outbox is nobody's, so its changes go unheard.
 */
export function watchOutbox(sessionId: SessionId, staff: string | null, listener: (holder: string | null | undefined) => void) {
  const key = storageKey(sessionId, staff);
  const heard = (event: StorageEvent) => {
    if ((event.key === key || event.key === null) && !closed.has(key)) listener(outboxHolder(sessionId, staff));
  };
  window.addEventListener("storage", heard);
  return () => window.removeEventListener("storage", heard);
}

/** A sheet lets go of the round: with nothing left to keep, its record goes too. */
export function releaseOutbox(sessionId: SessionId, staff: string | null, holder: string) {
  const key = storageKey(sessionId, staff);
  const kept = parse(read(key));
  if (!closed.has(key) && kept?.holder === holder && !kept.entries.length) store(key, [], undefined);
}

/**
 * Answers heard by a sheet that no longer holds the round, for saves it sent: a key mapped to `null` was
 * saved and leaves the phone, and an entry with its answer (a conflict, a refusal) replaces the one kept
 * under its key. Nothing else changes, the holder included, so a late answer never wipes what the sheet
 * holding the round keeps.
 */
export function answerOutbox(sessionId: SessionId, staff: string | null, answers: ReadonlyMap<string, OutboxEntry | null>) {
  const key = storageKey(sessionId, staff);
  if (closed.has(key) || !answers.size) return;
  const kept = parse(read(key));
  if (!kept) return;
  store(key, kept.entries.flatMap((entry) => (answers.has(entry.key) ? (answers.get(entry.key) ? [answers.get(entry.key)!] : []) : [entry])), kept.holder);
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
 * How many lines have a count this phone keeps for the round that the sheet still has to send or settle: no
 * answer yet, or a conflict to choose on. An older save sent again first is the same line. A count not taken is
 * only for the counter to see, and leaves with OK.
 */
export function useKeptCounts(sessionId: SessionId, staff: string | null) {
  const subscribe = useCallback((listener: () => void) => subscribeOutbox(sessionId, staff, listener), [sessionId, staff]);
  const lines = () => new Set(loadOutbox(sessionId, staff).filter((entry) => entry.answer?.kind !== "refused").map((entry) => entry.lineId)).size;
  return useSyncExternalStore(subscribe, lines, () => 0);
}

/**
 * "All lots match" saves the line's balance at the moment the save lands. That is the number the
 * counter saw only while the screen is live and the save goes out at once. A match that hasn't gone
 * out while the phone is offline (tapped offline, still waiting when the connection dropped, or back
 * from storage while offline) is kept as the number shown, like any typed count: the balance when it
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
 * Splits what the phone kept into a draft per line (its newest number, or the answer still to see) and
 * the saves to send again first: an older number that went out with no answer yet. It goes out with its
 * own key, and the newer number then builds on the revision it returns, so a counter never conflicts
 * with their own save. An older number that never went out was typed over, and is dropped. Offline, a
 * match that never went out becomes the number shown (see `asShown`); online it goes out at once as it was.
 */
export function restoreOutbox(entries: readonly OutboxEntry[], online: boolean) {
  const drafts = new Map<LineId, OutboxEntry>();
  const due = new Map<LineId, OutboxEntry>();
  for (const entry of [...entries].sort((a, b) => a.seq - b.seq)) {
    const older = drafts.get(entry.lineId);
    if (older?.sent && !older.answer) due.set(entry.lineId, older);
    drafts.set(entry.lineId, entry.answer || online ? entry : asShown(entry));
  }
  return { drafts, due };
}
