// Browser fixtures have no Clerk session: a signed-in placeholder and inert account controls.
import type { ReactNode } from "react";

let user = { primaryEmailAddress: { emailAddress: "fixture@example.com" } };
/** Who is signed in, for a fixture whose pages show it. Set it before rendering. */
export function signInAs(emailAddress: string) {
  user = { primaryEmailAddress: { emailAddress } };
}

export function useUser() {
  return { isLoaded: true, isSignedIn: true, user };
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
export function SignIn() {
  return null;
}
export function SignUp() {
  return null;
}
export function SignOutButton({ children }: { children?: ReactNode }) {
  return <>{children}</>;
}
/** The account page's "Manage sign-in" opens Clerk's profile; fixtures have none to open. */
export function useClerk() {
  return { openUserProfile: () => undefined, signOut };
}
