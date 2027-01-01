import type { Id } from "convex/_generated/dataModel";
import { useSyncExternalStore } from "react";
import { unsent } from "./unsent";
import { NotSent, sendFile, type FilePurpose, type Prepared, type UploadDeps, type UploadJob } from "./upload";
import { errorText } from "@/shared/format/errors";

/**
 * Files waiting to be sent. Kept in memory outside the screens, so closing the camera or changing page does
 * not lose a photo; never written to the device's storage. Closing the browser tab asks first. A file is
 * only sent while the person who added it is signed in (the server refuses any other), and `claim` empties
 * what another person left.
 */
export type Queued = UploadJob & {
  key: string;
  /** Who added it: only they see or send it. */
  owner: string | null;
  preview: string;
  status: "sending" | "waiting" | "refused";
  problem?: string;
};

let items: readonly Queued[] = [];
const { listeners } = unsent;
let deps: UploadDeps | undefined;
let listening = false;
/** Who is signed in, as the screens last said. */
let sender: string | null = null;

const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ""; };

function set(next: readonly Queued[]) {
  items = next;
  unsent.count = next.length;
  if (typeof window !== "undefined") {
    if (items.some(item => item.status !== "refused")) window.addEventListener("beforeunload", warn);
    else window.removeEventListener("beforeunload", warn);
  }
  listeners.forEach(listener => listener());
}
const update = (key: string, changes: Partial<Queued>) => set(items.map(item => item.key === key ? { ...item, ...changes } : item));

async function send(key: string) {
  const item = items.find(entry => entry.key === key);
  if (!item || !deps || item.owner !== sender) return;
  update(key, { status: "sending", problem: undefined });
  const job: UploadJob = { customerId: item.customerId, purpose: item.purpose, takenAt: item.takenAt, takenBy: item.takenBy, prepared: item.prepared, ticket: item.ticket };
  try {
    await sendFile(job, deps);
    drop(key);
  } catch (error) {
    update(key, { ticket: job.ticket, purpose: job.purpose, status: error instanceof NotSent ? "waiting" : "refused", problem: errorText(error, "Not sent. Try again.") });
  }
}

export function drop(key: string) {
  const item = items.find(entry => entry.key === key);
  if (item) URL.revokeObjectURL(item.preview);
  set(items.filter(entry => entry.key !== key));
}

export function retryWaiting(owner: string | null) {
  for (const item of items) if (item.owner === owner && item.status === "waiting") void send(item.key);
}

/** "Send again" on one file, after any failure. */
export function retry(key: string) {
  void send(key);
}

/** Drops everything not saved yet: signing out, after the person agreed. */
export function empty() {
  for (const item of items) drop(item.key);
}

export function enqueue(owner: string | null, using: UploadDeps, added: { customerId: Id<"customers">; purpose: FilePurpose; prepared: Prepared; takenAt: number }[]) {
  claim(owner, using);
  if (!listening && typeof window !== "undefined") {
    listening = true;
    window.addEventListener("online", () => retryWaiting(sender));
  }
  const next = added.map(entry => ({
    ...entry, ...(owner ? { takenBy: owner } : {}), key: crypto.randomUUID(), owner,
    preview: URL.createObjectURL(entry.prepared.thumb ?? entry.prepared.file), status: "sending" as const,
  }));
  set([...items, ...next]);
  for (const item of next) void send(item.key);
}

/** Says who is signed in now. Files another person left on this device are thrown away, never sent. */
export function claim(owner: string | null, using?: UploadDeps) {
  sender = owner;
  if (using) deps = using;
  for (const item of items) if (item.owner !== owner) drop(item.key);
}

export const queued = () => items;
export const unsentCount = () => items.length;

const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
export function useQueued(customerId: Id<"customers">, owner: string | null): Queued[] {
  return useSyncExternalStore(subscribe, queued, queued).filter(item => item.customerId === customerId && item.owner === owner);
}

// The admin shell asks these without loading this file's uploading (./unsent).
unsent.claim = claim;
unsent.empty = empty;
unsent.forget = (customerId) => { for (const item of items) if (item.customerId === customerId) drop(item.key); };
