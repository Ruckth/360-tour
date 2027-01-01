import type { ReactNode } from "react";
import { EMAIL } from "../sample/resort";

/** The login library inside the frame: the sample person, signed in, with nowhere to sign out to. */
const user = { id: "guser", fullName: "Ploy", primaryEmailAddress: { emailAddress: EMAIL } };
const nothing = async () => null;
const session = { isLoaded: true, isSignedIn: true, userId: user.id, sessionId: "gsession", getToken: nothing, signOut: nothing };
export const useUser = () => ({ isLoaded: true, isSignedIn: true, user });
export const useAuth = () => session;
export const useClerk = () => ({ openUserProfile: () => undefined, signOut: nothing });
const Children = ({ children }: { children?: ReactNode }) => <>{children}</>;
export { Children as SignInButton, Children as SignOutButton };
const None = () => null;
export const UserButton = Object.assign(() => <span aria-hidden className="inline-block size-7 rounded-full bg-muted" />, { MenuItems: None, Action: None });
export const SignIn = None;
