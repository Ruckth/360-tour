import { useAuth } from "@clerk/tanstack-react-start";
import { forgetKept } from "@/lib/react/kept-for-tab";
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useSyncExternalStore, type ReactNode } from "react";

type Auth = ReturnType<typeof useAuth>;
type Held = Pick<Auth, "userId" | "sessionId" | "orgId" | "orgRole" | "sessionClaims"> & { /** Their sign-in ended while the page was held. */ ended: boolean };

/** The person whose staff page is on screen. Only the admin's frame holds one; guest pages never do. */
let held: Held | null = null;
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
function set(next: Held | null) {
  if (next === held) return;
  held = next;
  for (const listener of listeners) listener();
}
/** Resolves when the hold or the sign-in changes, or after `ms`. */
const change = (ms?: number) => new Promise<void>((resolve) => {
  const done = () => { stop(); clearTimeout(timer); resolve(); };
  const stop = subscribe(done);
  const timer = ms === undefined ? undefined : setTimeout(done, ms);
});

/** The page is no longer held. */
const letGo = () => set(null);
/** Someone who presses Sign out means it: nothing of theirs stays on screen or kept for this tab. */
export const releaseSession = () => { forgetKept(); letGo(); };

type HeldAuth = Auth & {
  /** The sign-in ended by itself: the page stays, and a sign-in window comes over it. */
  signedOut: boolean;
  /** Signed out, and the sign-in service is busy: it says neither who is signed in nor that nobody is. */
  signingIn: boolean;
  /** Another person signed in over a held page. Nothing of the first person may be drawn or sent any more. */
  replaced: boolean;
  hold?: () => () => void;
};
const HeldContext = createContext<HeldAuth | null>(null);

/** Clerk's sign-in, except that a held staff page keeps its person while they are signed out. Without the provider it is Clerk's own. */
export function useHeldAuth(): HeldAuth {
  const live = useAuth();
  return useContext(HeldContext) ?? { ...live, signedOut: false, signingIn: false, replaced: false };
}
/** The same for a component that must also work without Clerk around it. */
export const useSignedOut = () => {
  const auth = useContext(HeldContext);
  return { signedOut: auth?.signedOut ?? false, signingIn: auth?.signingIn ?? false, replaced: auth?.replaced ?? false };
};

/** While mounted (the admin's frame), an ended sign-in keeps this page and what was typed on it. */
export function useHoldSession() {
  const hold = useContext(HeldContext)?.hold;
  useEffect(() => hold?.(), [hold]);
}

/** Convex asks again this often while Clerk gives no token to someone still signed in, before it gives up. */
const RETRY_MS = 5_000, RETRIES = 12;

/**
 * Around Convex's provider. A sign-in that ends by itself (it ran out, or another tab signed out) would otherwise
 * empty every answer on the page at once, and take down what was typed with it. While a page is held, Convex is
 * told to wait for the next token instead: the answers stay as they were and nothing more is read or saved.
 */
export function HeldSessionProvider({ children }: { children: ReactNode }) {
  const live = useAuth();
  const now = useSyncExternalStore(subscribe, () => held, () => null);
  const latest = useRef(live);
  useLayoutEffect(() => { latest.current = live; });
  const { isLoaded, isSignedIn, userId } = live;
  // Whoever waits for a token looks again; and a hold remembers that its sign-in ended.
  useEffect(() => {
    if (!isLoaded) return;
    if (!isSignedIn && held && !held.ended) set({ ...held, ended: true });
    else if (held?.ended && userId === held.userId) set({ ...held, ended: false });
    else for (const listener of [...listeners]) listener();
  }, [isLoaded, isSignedIn, userId]);

  const hold = useCallback(() => {
    const { userId, sessionId, orgId, orgRole, sessionClaims } = latest.current;
    if (!userId) return letGo;
    // The first session stays the one Convex knows, so signing in again as the same person changes nothing for it.
    set({ userId, sessionId, orgId, orgRole, sessionClaims, ended: false } as Held);
    return letGo;
  }, []);

  const getToken = useCallback<Auth["getToken"]>(async (options) => {
    for (let tries = 0; ; tries++) {
      const token = await latest.current.getToken(options).catch(() => null), { isSignedIn, userId } = latest.current;
      // Never one person's token for another person's page.
      if (held && isSignedIn && userId !== held.userId) return null;
      if (token || !held) return token;
      if (isSignedIn) {
        if (tries >= RETRIES && navigator.onLine) return null;
        await change(RETRY_MS);
      } else await change();
    }
  }, []);

  const value = useMemo<HeldAuth>(() => {
    const own = { signedOut: false, signingIn: false, replaced: false, hold };
    // Clerk says "not loaded" for a moment while it sets a new session. For a page whose sign-in ended that is still signed out.
    if (!now || !isLoaded && !now.ended) return { ...live, getToken, ...own };
    const same = { userId: now.userId, sessionId: now.sessionId, orgId: now.orgId, orgRole: now.orgRole, sessionClaims: now.sessionClaims };
    if (!isLoaded || !isSignedIn) return { ...live, ...same, isLoaded: true, isSignedIn: true, getToken, ...own, signedOut: true, signingIn: !isLoaded } as HeldAuth;
    if (userId === now.userId) return { ...live, ...same, getToken, ...own } as HeldAuth;
    return { ...live, getToken, ...own, replaced: now.ended };
  }, [live, now, isLoaded, isSignedIn, userId, getToken, hold]);
  return <HeldContext.Provider value={value}>{children}</HeldContext.Provider>;
}

/** What Convex's provider reads. A replaced page gets no sign-in at all: it is on its way to a reload. */
export function useConvexSession(): Auth {
  const auth = useHeldAuth();
  return auth.replaced ? ({ ...auth, isSignedIn: false, userId: null, sessionId: null } as unknown as Auth) : auth;
}
