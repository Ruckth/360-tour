import { v, type Infer } from 'convex/values';

/**
 * Ask AI task cards: pure rules shared by the backend engine and the browser. No server imports.
 * A card is a pending change the server prepared; only its asker's Confirm runs it.
 */

/** A pending card can be confirmed for this long after the server prepared it. */
export const CHANGE_TTL_MS = 10 * 60_000;
/** A confirmed change can be undone for this long, and only while its records are unchanged since. */
export const UNDO_WINDOW_MS = 30 * 86_400_000;
/** A running change whose worker reported no progress for this long reads as failed. */
export const RUN_STALL_MS = 15 * 60_000;

export const staffTaskOp = v.union(v.literal('create'), v.literal('update'), v.literal('delete'), v.literal('run'));
export type StaffTaskOp = Infer<typeof staffTaskOp>;

/** Stored status. `running` is the claim taken before side effects; `replaced` is a card a newer one superseded. */
export const staffTaskStatus = v.union(
  v.literal('pending'), v.literal('running'), v.literal('confirmed'), v.literal('cancelled'),
  v.literal('expired'), v.literal('stale'), v.literal('failed'), v.literal('replaced'),
);
export type StaffTaskStatus = Infer<typeof staffTaskStatus>;
/** What a card shows: the stored status, with expiry, stalls and undo applied at read time. */
export type EffectiveStaffTaskStatus = StaffTaskStatus | 'undone';

/**
 * Typed card values. The browser formats each in the viewer's language; the server never writes sentences.
 * `date` is a resort calendar date (YYYY-MM-DD), `money` is integer satang, `count` with `atLeast` reads "500+",
 * `percent` is basis points and `choice` a key the browser words (Commerce.assistant.values.choice.<key>).
 */
export const cardValue = v.union(
  v.object({ type: v.literal('text'), text: v.string() }),
  v.object({ type: v.literal('sku'), sku: v.union(v.string(), v.null()) }),
  v.object({ type: v.literal('method'), method: v.string() }),
  v.object({ type: v.literal('date'), date: v.string() }),
  v.object({ type: v.literal('money'), satang: v.number() }),
  v.object({ type: v.literal('count'), count: v.number(), atLeast: v.optional(v.boolean()) }),
  v.object({ type: v.literal('state'), on: v.boolean() }),
  /** A percentage in basis points (1500 = 15%), e.g. a coupon's discount. */
  v.object({ type: v.literal('percent'), basisPoints: v.number() }),
  /** One of a few named options (a key, worded in the browser), e.g. what a coupon applies to. */
  v.object({ type: v.literal('choice'), choice: v.string() }),
);
export type CardValue = Infer<typeof cardValue>;

/** One card row: a label key (translated in the browser), its value and, for a change, the value before. */
export const cardRow = v.object({ label: v.string(), value: cardValue, before: v.optional(cardValue) });
export type CardRow = Infer<typeof cardRow>;

/** The card's undo line: can be undone, can be undone until a time, or cannot be undone. */
export const undoLine = v.union(
  v.object({ type: v.literal('undoable') }),
  v.object({ type: v.literal('until'), at: v.number() }),
  v.object({ type: v.literal('irreversible') }),
);
export type UndoLine = Infer<typeof undoLine>;

/** Written to a domain's history when Ask AI made the change, so history can link back to the card. */
export const recordOrigin = v.object({ via: v.literal('askAi'), changeId: v.id('staffTaskChanges') });
export type RecordOrigin = Infer<typeof recordOrigin>;

type StatusFields = {
  status: StaffTaskStatus; expiresAt: number;
  claimedAt?: number; progress?: { updatedAt: number } | null; undoneBy?: unknown;
};

export function effectiveStatus(change: StatusFields, now: number): EffectiveStaffTaskStatus {
  if (change.status === 'pending' && now >= change.expiresAt) return 'expired';
  if (change.status === 'running') {
    const lastSign = change.progress?.updatedAt ?? change.claimedAt ?? 0;
    if (now - lastSign >= RUN_STALL_MS) return 'failed';
  }
  if (change.status === 'confirmed' && change.undoneBy) return 'undone';
  return change.status;
}

/**
 * The most links the undo-chain rule reads from one change, up (`undoOf`) and down (`undoneBy`). A longer chain is cut
 * off: its parity and roles are not known, so it reads with the plain labels (see undoChainState).
 */
export const UNDO_CHAIN_MAX = 20;

/** An undo card's role: an undo takes the original change's effect off, a redo (an undo of an undo) puts it back. */
export const undoRole = v.union(v.literal('undo'), v.literal('redo'));
export type UndoRole = Infer<typeof undoRole>;

/**
 * A change's place in its undo chain. An undo is a new change (undoOf → its target), and a confirmed undo marks only
 * that target (undoneBy → the undo). So after A ← B (undo) ← C (redo, the undo of B), A still names only B: the chain
 * says A's effect is back in place. Roles alternate from the forward change at the root: undo, redo, undo, …
 */
export type UndoChain<Id extends string = string> = {
  /** This change's own role: null for a forward change. */
  role: UndoRole | null;
  /**
   * The newest change along this change's undoneBy links that ran, with its role. Null when none undid it, or when the
   * chain was cut off (then readers fall back to the stored undoneBy, as an undo).
   */
  latest: { changeId: Id; role: UndoRole } | null;
  /** Whether this change's own effect is in place: an even number of its undoneBy links ran (none included). */
  inPlace: boolean;
};

/** The role of an undo card `depth` (at least 1) undoOf links below its forward change. */
const roleAt = (depth: number): UndoRole => (depth % 2 === 1 ? 'undo' : 'redo');

/**
 * The chain rule, on loaded rows. `depth`: how many undoOf links lead from this change up to its forward change.
 * `links`: the changes along its undoneBy links, oldest first. A link counts only if it ran (confirmed); the chain
 * ends at the first one that did not.
 *
 * Callers read one link past the cap each way (`depth` and `links` up to UNDO_CHAIN_MAX + 1), so the rule can tell a
 * chain it read whole from a longer one. A cut-off chain claims nothing it did not read: never `put_back` and never a
 * redo. It reads as the stored fields alone say: an undo card is an undo, no newest link is named (readers link the
 * direct undoneBy, as an undo) and a change whose undo ran is undone.
 */
export function undoChainState<Id extends string>(depth: number, links: readonly { _id: Id; status: StaffTaskStatus }[]): UndoChain<Id> {
  let ran = 0;
  while (ran < links.length && links[ran].status === 'confirmed') ran++;
  if (depth > UNDO_CHAIN_MAX || ran > UNDO_CHAIN_MAX) return { role: depth === 0 ? null : 'undo', latest: null, inPlace: ran === 0 };
  const newest = ran > 0 ? links[ran - 1] : null;
  return {
    role: depth === 0 ? null : roleAt(depth),
    latest: newest && { changeId: newest._id, role: roleAt(depth + ran) },
    inPlace: ran % 2 === 0,
  };
}

/** What a change reads as once its undo chain counts: `put_back` when it was undone and a later link put its effect back. */
export type ShownStaffTaskStatus = EffectiveStaffTaskStatus | 'put_back';

/**
 * The status the browser, the AI's list_recent_changes and its history notes show. The undo rule itself still uses
 * effectiveStatus: a change put back by a redo is undone as far as Undo goes (undo the newest change instead).
 */
export function shownStatus(change: StatusFields, chain: Pick<UndoChain, 'latest' | 'inPlace'> | null, now: number): ShownStaffTaskStatus {
  const status = effectiveStatus(change, now);
  return status === 'undone' && chain?.latest && chain.inPlace ? 'put_back' : status;
}

/**
 * Why an undo can't be prepared. Each key implies the next step for the person:
 * not_allowed (ask the maker or an owner), not_done (nothing ran, nothing to undo),
 * already_undone (undo the newest change instead), irreversible (the card said so),
 * window_passed (the 30 days passed; change it again by hand), window_closed (the change's own shorter time limit
 * passed, a tracking link's 10 minutes; change it by hand), changed_since (open the record; it moved).
 */
export type UndoRefusal = 'not_allowed' | 'not_done' | 'already_undone' | 'irreversible' | 'window_passed' | 'window_closed' | 'changed_since';

/** What the rule needs from a change: its status fields, when it ran, and whether (until when) it can be reversed. */
type UndoSubject = StatusFields & { resolvedAt?: number; undo?: { type?: string; until?: number } | null };
/** Who is asking: whether they made the change, and whether they are an owner. */
type UndoViewer = { mine: boolean; isOwner: boolean };

/**
 * By the person who made the change or any owner; within the window (30 days, or the task's own `undo.until` when it
 * sets one); only once; never for irreversible tasks. A `fields` payload whose time limit is no later than the change
 * itself has no undo at all (an undo that archived its record leaves its redo so: archived is final).
 * The browser runs it on a change view with its own clock; the server enforces it again on undo and Confirm.
 */
export function undoEligibility(change: UndoSubject, viewer: UndoViewer, now: number): { ok: true } | { ok: false; reason: UndoRefusal } {
  if (!viewer.mine && !viewer.isOwner) return { ok: false, reason: 'not_allowed' };
  const status = effectiveStatus(change, now);
  if (status === 'undone') return { ok: false, reason: 'already_undone' };
  if (status !== 'confirmed' || change.resolvedAt === undefined) return { ok: false, reason: 'not_done' };
  if (!change.undo) return { ok: false, reason: 'irreversible' };
  const isCostMethod = change.undo.type === 'costMethodChange';
  if (!isCostMethod && change.undo.until !== undefined && change.undo.until <= change.resolvedAt) return { ok: false, reason: 'irreversible' };
  // A task's own limit replaces the 30-day window: shorter marketing limits say window_closed, cost-method limits say window_passed.
  if (change.undo.until !== undefined) {
    if (now >= change.undo.until) return { ok: false, reason: isCostMethod ? 'window_passed' : 'window_closed' };
    return { ok: true };
  }
  if (now - change.resolvedAt > UNDO_WINDOW_MS) return { ok: false, reason: 'window_passed' };
  return { ok: true };
}

/** The form typed values are compared in: NFKC, outer spaces trimmed, inner runs of spaces collapsed. */
export const typedForm = (value: string) => value.normalize('NFKC').trim().replace(/\s+/g, ' ');

/** High-impact cards: the typed value must match the expected value exactly, ignoring outer and repeated spaces. */
export function typedMatches(expected: string, typed: string | undefined | null): boolean {
  const want = typedForm(expected);
  return want.length > 0 && typeof typed === 'string' && typedForm(typed) === want;
}

/** The shortest value (typed form) the chat may copy from the owner's words; shorter ones are too easy to find by chance. */
export const OWNER_VALUE_MIN = 4;

type Edges = { word: RegExp; joiner: RegExp };
const REFERENCE: Edges = { word: /[\p{L}\p{N}\p{M}]/u, joiner: /[/.-]/ };
/** Thai, Chinese and Japanese are written without spaces, so their letters may touch an address; ones that look like ours may not. */
const EMAIL: Edges = { word: /[\p{Script=Latin}\p{Script=Cyrillic}\p{Script=Greek}\p{N}@]/u, joiner: /[._%+'-]/ };

/** Whether the character at `index` would join a match to the text beside it: a word character, or a joiner followed (on the far side) by one. */
function joins(text: string, index: number, step: 1 | -1, { word, joiner }: Edges) {
  const char = text[index];
  if (char === undefined) return false;
  if (word.test(char)) return true;
  return joiner.test(char) && word.test(text[index + step] ?? '');
}

function wroteWhole(haystack: string, want: string, edges: Edges) {
  for (let at = haystack.indexOf(want); at !== -1; at = haystack.indexOf(want, at + 1)) {
    if (!joins(haystack, at - 1, -1, edges) && !joins(haystack, at + want.length, 1, edges)) return true;
  }
  return false;
}

/**
 * Whether the owner wrote `value` in `text` as a whole value (both in typed form): not part of a longer word or reference
 * (no letter or digit beside it, and no `/ - .` that joins it to one; a full stop ending the sentence is fine), and the
 * value itself is at least OWNER_VALUE_MIN characters with a digit in it, so a word like "approved" or a lone "1" never
 * passes as an approval reference. Pure.
 */
export function ownerWroteValue(text: string, value: string): boolean {
  const want = typedForm(value);
  if (want.length < OWNER_VALUE_MIN || !/\p{N}/u.test(want)) return false;
  return wroteWhole(typedForm(text), want, REFERENCE);
}

/** Whether the owner wrote this whole email address in `text`, in any capitals: never a part of a longer one. Pure. */
export function ownerWroteEmail(text: string, email: string): boolean {
  const want = typedForm(email).toLowerCase();
  return want.includes('@') && wroteWhole(typedForm(text).toLowerCase(), want, EMAIL);
}

/** JSON with object keys sorted at every level, so equal values always give the same text (and digest). */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(item => canonicalJson(item === undefined ? null : item)).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value).filter(([, item]) => item !== undefined).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}
