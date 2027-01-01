import { useSyncExternalStore } from "react";
import type { Id } from "convex/_generated/dataModel";
import type { CommerceAccess, ExternalMethod } from "./types";

/*
 * What every checkout needs from the pay desk: this device, tab and till, whether it can take payment,
 * and the connection. The attempt flow's own rules are in pay-desk-rules, loaded with the pay panel.
 */

/** Whether this till can take payment now. */
export type PayMode = CommerceAccess["pay"];

const DEVICE_KEY = "checkout.deviceKey";
const TILL_KEY = "checkout.tillId";
const memory = new Map<string, string>();

/** A random opaque key: 32 URL-safe characters (the server accepts 20–128). */
export function randomKey() {
  const bytes = new Uint8Array(24);
  globalThis.crypto.getRandomValues(bytes);
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
export const validKey = (key: string | null | undefined): key is string => typeof key === "string" && /^[A-Za-z0-9_-]{20,128}$/.test(key);

export function stored(store: () => Storage, key: string, create?: () => string) {
  try {
    const value = store().getItem(key);
    if (validKey(value) || !create) return value;
    const made = memory.get(key) ?? create();
    store().setItem(key, made);
    return made;
  } catch {
    if (!memory.has(key) && create) memory.set(key, create());
    return memory.get(key) ?? null;
  }
}
const local = () => window.localStorage;
export const session = () => window.sessionStorage;

/** The payment somebody chose to hand over from the sign-out question: its picker opens by itself. */
let handOverAsked: string | null = null;
const handOverListeners = new Set<() => void>();
export function askHandOver(attemptId: string | null) {
  handOverAsked = attemptId;
  for (const fn of handOverListeners) fn();
}
export const useHandOverAsked = () => useSyncExternalStore((fn) => { handOverListeners.add(fn); return () => { handOverListeners.delete(fn); }; }, () => handOverAsked, () => null);

/** This browser, kept across reloads and shared by its tabs: the server's till for it is found by this key. */
export const deviceKey = () => stored(local, DEVICE_KEY, randomKey)!;

/** The server's till for this device (commerce/tills), once it has one. */
export const serverTillId = () => stored(local, TILL_KEY) as Id<"tills"> | null;
const tillListeners = new Set<() => void>();
export function rememberTill(id: Id<"tills">) {
  if (serverTillId() === id) return;
  try { window.localStorage.setItem(TILL_KEY, id); } catch { memory.set(TILL_KEY, id); }
  for (const fn of tillListeners) fn();
}
/** The server's till for this device, re-rendering when its acknowledgement names it. */
export function useServerTillId() {
  return useSyncExternalStore((fn) => { tillListeners.add(fn); return () => { tillListeners.delete(fn); }; }, serverTillId, () => null);
}

/**
 * The till a payment attempt belongs to: the server's till once this device has one. Before the
 * device is admitted the server refuses with a reload, so the placeholder is never stored.
 */
export const tillId = (): string => serverTillId() ?? "unadmitted";

/** The pay mode to reopen for an attempt that is already running: its single method, or split. */
export function resumeMode(legs: readonly { method: ExternalMethod; state: string }[]): ExternalMethod | "split" | "none" {
  const live = legs.filter((leg) => leg.state !== "declined");
  if (!live.length) return legs.length ? legs[legs.length - 1].method : "none";
  return live.length === 1 ? live[0].method : "split";
}

/** A key per payment attempt, reused if that attempt is retried. randomUUID needs a secure context. */
export function newAttemptKey() {
  return globalThis.crypto?.randomUUID?.() ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}
