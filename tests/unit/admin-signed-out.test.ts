// @vitest-environment happy-dom
// The real shell, the real hold and the real Convex client over a stand-in server. A sign-in that ends by itself
// leaves the page and what was typed on it; the same person goes on, anyone else starts from nothing.
import { createElement, Fragment, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { useQuery, ConvexReactClient } from "convex/react";
import { ConvexProviderWithClerk } from "convex/react-clerk";
import { makeFunctionReference } from "convex/server";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AdminShell } from "@/components/admin/AdminShell";
import { HeldSessionProvider, releaseSession, useConvexSession } from "@/lib/react/held-session";
import { staffAccessFor } from "./admin-shell-convex";
import { access, StandInSocket, WHO } from "./convex-stand-in-socket";

const session = vi.hoisted(() => ({ person: "" as string, id: "", listeners: new Set<() => void>(), asked: 0, between: false }));
vi.mock("@clerk/tanstack-react-start", async () => {
  const { useSyncExternalStore } = await import("react");
  const { token } = await import("./convex-stand-in-socket");
  const subscribe = (listener: () => void) => { session.listeners.add(listener); return () => session.listeners.delete(listener); };
  const usePerson = () => useSyncExternalStore(subscribe, () => session.person);
  /** As Clerk while it sets a session: it says neither who is signed in nor that nobody is. */
  const useBetween = () => useSyncExternalStore(subscribe, () => session.between);
  // Five seconds: the token runs out soon after the sign-in does.
  const getToken = async () => { session.asked++; return session.person ? token(session.person, 5) : null; };
  return {
    useUser: () => { const id = usePerson(); if (useBetween()) return { isLoaded: false, isSignedIn: undefined, user: undefined }; return { isLoaded: true, isSignedIn: !!id, user: id ? { id, primaryEmailAddress: { emailAddress: `${id}@example.com` } } : null }; },
    useAuth: () => { const id = usePerson(); if (useBetween()) return { isLoaded: false, isSignedIn: undefined, userId: undefined, sessionId: undefined, getToken }; return { isLoaded: true, isSignedIn: !!id, userId: id || null, sessionId: id ? session.id : null, getToken }; },
    useClerk: () => ({}), SignIn: () => null, SignInButton: ({ children }: { children: ReactNode }) => children, SignOutButton: ({ children }: { children: ReactNode }) => children,
  };
});
vi.mock("@/platform/navigation", () => ({
  usePathname: () => "/admin/chats", useSearchParams: () => new URLSearchParams(), useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  usePagePathname: () => "/admin/chats", usePageSearchParams: () => new URLSearchParams(), useNavigationBlocker: () => undefined,
}));
const who = makeFunctionReference<"query", Record<string, never>, string>(WHO);
/** Stands for any page: one live answer, one box someone types in. */
function Page() { return createElement(Fragment, null, createElement("p", { id: "who" }, useQuery(who, {})), createElement("input", { "aria-label": "Note" })); }
vi.mock("@/components/admin/ConfirmDialog", () => ({ ConfirmProvider: () => createElement(Page), useConfirm: () => vi.fn() }));

const Convex = ({ children }: { children?: ReactNode }) => ConvexProviderWithClerk({ client, useAuth: useConvexSession, children });
let root: Root, client: ConvexReactClient;
const reload = vi.fn();
const text = () => document.body.textContent ?? "";
const note = () => document.querySelector<HTMLInputElement>('input[aria-label="Note"]');
const windowOpen = () => document.querySelector('[data-testid="signed-out-window"]');
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const until = (check: () => void) => vi.waitFor(check, { timeout: 8_000, interval: 10 });
function become(person: string, id: string, between = false) { session.person = person; session.id = id; session.between = between; for (const listener of [...session.listeners]) listener(); }

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", false);
  HTMLDialogElement.prototype.showModal ??= function () { this.open = true; };
  vi.spyOn(window.location, "reload").mockImplementation(reload);
  vi.spyOn(console, "error").mockImplementation(() => {});
  access.first = staffAccessFor("manager", "first@example.com");
  access.second = staffAccessFor("owner", "second@example.com");
  client = new ConvexReactClient("https://stand-in.convex.cloud", { webSocketConstructor: StandInSocket as unknown as typeof WebSocket, unsavedChangesWarning: false });
  become("first", "s1");
  root = createRoot(document.body.appendChild(document.createElement("div")));
  root.render(createElement(HeldSessionProvider, null, createElement(Convex, null, createElement(AdminShell, null, null))));
  await until(() => expect(document.querySelector("#who")?.textContent).toBe("first"));
  note()!.value = "half a sentence";
});
afterEach(async () => {
  root.unmount();
  releaseSession();
  session.between = false;
  await client.close();
  document.body.replaceChildren();
  reload.mockClear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("keeps the page and what was typed when the sign-in ends by itself, past the token's end, and goes on after signing in again", async () => {
  const typed = note();
  become("", "");
  await until(() => expect(windowOpen()).not.toBeNull());
  expect(windowOpen()!.textContent).toContain("Sign in as first@example.com to go on. What you typed is still here.");
  // An Enter already on its way must not press "Close this page instead".
  await until(() => expect(document.activeElement?.id).toBe("signed-out-title"));
  await pause(5_500);
  expect(note()).toBe(typed);
  expect([typed!.value, document.querySelector("#who")!.textContent]).toEqual(["half a sentence", "first"]);
  become("first", "s2");
  await until(() => expect(windowOpen()).toBeNull());
  await pause(300);
  expect(note()).toBe(typed);
  expect([typed!.value, document.querySelector("#who")!.textContent, reload.mock.calls.length]).toEqual(["half a sentence", "first", 0]);
}, 20_000);

it("keeps the page and what was typed while the sign-in service sets the new session", async () => {
  const typed = note();
  become("", "");
  await until(() => expect(windowOpen()).not.toBeNull());
  become("", "", true);
  await until(() => expect(windowOpen()!.querySelector('[aria-label="Loading the sign-in"]')).not.toBeNull());
  expect([note() === typed, document.documentElement.hasAttribute("data-signed-out")]).toEqual([true, true]);
  become("first", "s2");
  await until(() => expect(windowOpen()).toBeNull());
  await until(() => expect(document.querySelector("#who")?.textContent).toBe("first"));
  expect(note()).toBe(typed);
  expect([typed!.value, reload.mock.calls.length, document.documentElement.hasAttribute("data-signed-out")]).toEqual(["half a sentence", 0, false]);
}, 20_000);

it("shows nothing of the first person once another one signs in over it", async () => {
  become("", "");
  await until(() => expect(windowOpen()).not.toBeNull());
  become("second", "s3");
  await until(() => expect(reload).toHaveBeenCalled());
  expect([note(), windowOpen(), document.querySelector("#who")]).toEqual([null, null, null]);
  expect(text()).not.toContain("first");
});

it("clears the page at once for someone who presses Sign out", async () => {
  releaseSession();
  become("", "");
  await until(() => expect(text()).toContain("Sign in to work"));
  expect([note(), windowOpen()]).toEqual([null, null]);
});
