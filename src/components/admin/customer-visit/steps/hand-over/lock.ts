import { useSyncExternalStore } from "react";

/**
 * The hand-over lock of this browser (CONTRACTS 10). While it is set, the admin draws only the form, through
 * a refresh, Back and a new address. It keeps which form and whose, never an answer or a name. The staff member's 4-digit code
 * stays on this device as a salted slow hash: it protects against looking, not against someone who takes
 * the device apart.
 */
export type HandOver = { session: string; email: string; visit: string; formKey: string;
  /** Who the device was handed to; empty in a lock from before this was kept, which shows no form. */
  customerId: string; tries: number };

const LOCK = "visitHandOver";
const codeKey = (email: string) => `visitHandOverCode:${email}`;
export const MAX_TRIES = 5;

const listeners = new Set<() => void>();
const changed = () => listeners.forEach((listener) => listener());
function subscribe(listener: () => void) {
  listeners.add(listener);
  window.addEventListener("storage", listener);
  return () => { listeners.delete(listener); window.removeEventListener("storage", listener); };
}
const read = () => localStorage.getItem(LOCK);

/** A stored lock that can't be read still locks: only signing in again lifts it. */
function parse(text: string): HandOver {
  try {
    const value = JSON.parse(text) as Partial<HandOver>;
    if (typeof value.session === "string" && typeof value.visit === "string" && typeof value.formKey === "string") {
      return { session: value.session, email: value.email ?? "", visit: value.visit, formKey: value.formKey, customerId: typeof value.customerId === "string" ? value.customerId : "", tries: Number(value.tries) || 0 };
    }
  } catch { /* Below. */ }
  return { session: "", email: "", visit: "", formKey: "", customerId: "", tries: MAX_TRIES };
}

/** The lock, null when there is none; `undefined` before this browser was asked (server drawing). */
export function useHandOver(): HandOver | null | undefined {
  const text = useSyncExternalStore(subscribe, read, () => undefined);
  return text === undefined ? undefined : text === null ? null : parse(text);
}

/** The visit whose handed-over form couldn't be saved, for staff to see once the device is back. No answer is kept. */
const FAILED = "visitHandOverFailed";
export const useHandOverFailed = (visit: string) => useSyncExternalStore(subscribe, () => localStorage.getItem(FAILED) === visit, () => false);
export function setHandOverFailed(visit: string | null) {
  if (visit) localStorage.setItem(FAILED, visit);
  else localStorage.removeItem(FAILED);
  changed();
}

export function startHandOver(lock: Omit<HandOver, "tries">) {
  localStorage.setItem(LOCK, JSON.stringify({ ...lock, tries: 0 }));
  changed();
}
/** Writes who was signed in into a lock that names nobody, such as one that can't be read. */
export function stampHandOver(session: string) {
  const text = read();
  if (text === null) return;
  localStorage.setItem(LOCK, JSON.stringify({ ...parse(text), session }));
  changed();
}
/** A new sign-in chooses a new code. */
export function forgetCodes() {
  for (const key of Object.keys(localStorage)) if (key.startsWith(codeKey(""))) localStorage.removeItem(key);
}
export function endHandOver() {
  localStorage.removeItem(LOCK);
  changed();
}

const hex = (bytes: ArrayBuffer | Uint8Array) => [...new Uint8Array(bytes)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
async function hash(code: string, salt: string) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(code), "PBKDF2", false, ["deriveBits"]);
  return hex(await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt: new TextEncoder().encode(salt), iterations: 150_000 }, key, 256));
}

export const hasCode = (email: string) => localStorage.getItem(codeKey(email)) !== null;
export async function saveCode(email: string, code: string) {
  const salt = hex(crypto.getRandomValues(new Uint8Array(16)));
  localStorage.setItem(codeKey(email), `${salt}:${await hash(code, salt)}`);
}

/** Lifts the lock on the right code; a wrong one is counted, and after MAX_TRIES only signing in helps. */
export async function unlock(lock: HandOver, code: string): Promise<boolean> {
  const [salt, expected] = (localStorage.getItem(codeKey(lock.email)) ?? "").split(":");
  if (lock.tries < MAX_TRIES && expected && await hash(code, salt) === expected) {
    endHandOver();
    return true;
  }
  localStorage.setItem(LOCK, JSON.stringify({ ...lock, tries: lock.tries + 1 }));
  changed();
  return false;
}
