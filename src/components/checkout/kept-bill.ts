import { currentTab, claimTabKey } from "./pay-desk-tab";
import { serverTillId, session } from "./pay-desk";

/*
 * The bill this tab was on, so a glance at another page doesn't lose it. Kept for this tab only, for the person signed
 * in and this till, until it is paid, discarded or New order is tapped. After half an hour without a touch at Checkout
 * it starts clean. It holds ids only; the server says whether the bill may open again (mayReopen).
 */

const KEY = "checkout.bill";
export const BILL_IDLE_MS = 30 * 60_000;
/** Touches are noted at most this often. */
const NOTE_EVERY_MS = 10_000;

export type Person = { userId: string; sessionId: string };
type Kept = Person & { orderId: string; till: string | null; tab: string | null; at: number };

const listeners = new Set<() => void>();
const changed = () => { for (const listener of listeners) listener(); };

function read(): Kept | null {
  try {
    const kept: unknown = JSON.parse(session().getItem(KEY) ?? "null");
    return kept && typeof kept === "object" && "orderId" in kept && typeof kept.orderId === "string" ? kept as Kept : null;
  } catch { return null; }
}
function write(kept: Kept | null) {
  try {
    if (kept) session().setItem(KEY, JSON.stringify(kept));
    else session().removeItem(KEY);
  } catch { /* A browser without storage starts clean, as before. */ }
}

/** The bill to come back to, or null: another person, sign-in, till or tab, or too long ago. */
export function keptBill({ userId, sessionId }: Person): string | null {
  const kept = read();
  if (!kept || kept.userId !== userId || kept.sessionId !== sessionId || !(Date.now() - kept.at < BILL_IDLE_MS)) return null;
  const till = serverTillId(), tab = currentTab();
  // A duplicated tab copies this storage, but holds a key of its own.
  if ((kept.till && till && kept.till !== till) || !tab || kept.tab !== tab) return null;
  return kept.orderId;
}

/** For useSyncExternalStore: the answer can change when this tab's key is claimed or the bill is let go. */
export function subscribeKept(listener: () => void) {
  listeners.add(listener);
  void claimTabKey().then(changed);
  return () => { listeners.delete(listener); };
}

export function forgetBill() {
  write(null);
  changed();
}

/** Keeps this bill while it is on screen, noting each touch; returns how to stop. */
export function keepBill(orderId: string, person: Person) {
  const note = () => write({ ...person, orderId, till: serverTillId(), tab: currentTab(), at: Date.now() });
  const touched = () => {
    const kept = read();
    // Let go of meanwhile (paid, New order): a touch on the way out doesn't bring it back.
    if (kept?.orderId === orderId && Date.now() - kept.at >= NOTE_EVERY_MS) note();
  };
  note();
  if (!currentTab()) void claimTabKey().then(() => { if (read()?.orderId === orderId) note(); });
  window.addEventListener("pointerdown", touched, true);
  window.addEventListener("keydown", touched, true);
  return () => {
    window.removeEventListener("pointerdown", touched, true);
    window.removeEventListener("keydown", touched, true);
  };
}
