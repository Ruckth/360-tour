// Browser fixtures have no Clerk session: a signed-in placeholder and inert account controls.
import { useSyncExternalStore, type ReactNode } from "react";

let user = { primaryEmailAddress: { emailAddress: "fixture@example.com" } };
/** Who is signed in, for a fixture whose pages show it. Set it before rendering. */
export function signInAs(emailAddress: string) {
  user = { primaryEmailAddress: { emailAddress } };
}

/** The sign-in as Clerk tells it; `between` is its state while a session is being set. `slow`: its form doesn't load. */
type SignInState = "in" | "out" | "between" | "slow";
let state: SignInState = "in";
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
export function setSignIn(next: SignInState) {
  state = next;
  for (const listener of listeners) listener();
}
const useSignInState = () => useSyncExternalStore(subscribe, () => state, () => state);

export function useUser() {
  const now = useSignInState();
  if (now === "between") return { isLoaded: false, isSignedIn: undefined, user: undefined };
  return now === "in" ? { isLoaded: true, isSignedIn: true, user } : { isLoaded: true, isSignedIn: false, user: null };
}
// Clerk keeps these callbacks stable; changing them each render would repeatedly
// restart effects (including a channel setup check) instead of waiting for Retry.
const getToken = async () => null;
const signOut = async () => undefined;
// The Clerk user id: ?clerkUser= picks one (a re-created identity keeps its email but gets a new id),
// otherwise it follows ?account= so each fixture account is its own Clerk user.
const query = new URLSearchParams(location.search);
const userId = query.get("clerkUser") ?? `user_${query.get("account") ?? "fixture"}`;
export function useAuth() {
  const now = useSignInState();
  if (now === "between") return { isLoaded: false, isSignedIn: undefined, userId: undefined, sessionId: undefined, getToken, signOut };
  if (now !== "in") return { isLoaded: true, isSignedIn: false, userId: null, sessionId: null, getToken, signOut };
  return { isLoaded: true, isSignedIn: true, userId, sessionId: `sess_${userId}`, getToken, signOut };
}
export function ClerkProvider({ children }: { children?: ReactNode }) {
  return <>{children}</>;
}
const None = () => null;
export const UserButton = Object.assign(() => <span aria-hidden className="inline-block size-7 rounded-full bg-muted" />, { MenuItems: None, Action: None });
export function SignInButton({ children }: { children?: ReactNode }) {
  return <>{children}</>;
}
export function SignIn({ fallback }: { fallback?: ReactNode }) {
  return useSignInState() === "slow" ? <>{fallback}</> : null;
}
export function SignUp() {
  return null;
}
export function SignOutButton({ children }: { children?: ReactNode }) {
  return <>{children}</>;
}
/** The account page's "Manage sign-in" opens Clerk's profile; fixtures have none to open. */
export function useClerk() {
  return { openUserProfile: () => undefined, signOut, client: { signedInSessions: [] }, setActive: signOut };
}
