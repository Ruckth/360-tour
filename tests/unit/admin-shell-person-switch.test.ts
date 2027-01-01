// @vitest-environment happy-dom
// The real shell and the real Convex client over a stand-in socket. When one person's session takes over from
// another's without a sign-out, the new sign-in is confirmed first and the new answers come after it; in between
// nobody may see what the person before was allowed.
import { createElement, useCallback, useSyncExternalStore, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ConvexProviderWithAuth, ConvexReactClient } from "convex/react";
import { AdminShell } from "@/components/admin/AdminShell";
import { staffAccessFor, type ShellRole } from "./admin-shell-convex";
import { access, StandInSocket, token } from "./convex-stand-in-socket";

const session = vi.hoisted(() => ({ person: "", listeners: new Set<() => void>() }));
vi.mock("@clerk/tanstack-react-start", async () => {
  const { useSyncExternalStore } = await import("react");
  const subscribe = (listener: () => void) => { session.listeners.add(listener); return () => session.listeners.delete(listener); };
  return {
    useUser: () => {
      const id = useSyncExternalStore(subscribe, () => session.person);
      return { isLoaded: true, isSignedIn: true, user: { id, primaryEmailAddress: { emailAddress: `${id}@example.com` } } };
    },
    SignInButton: () => null,
    SignOutButton: ({ children }: { children: ReactNode }) => children,
  };
});
vi.mock("@/platform/navigation", () => ({
  usePathname: () => "/admin/chats", useSearchParams: () => new URLSearchParams(), useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  usePagePathname: () => "/admin/chats", usePageSearchParams: () => new URLSearchParams(), useNavigationBlocker: () => undefined,
}));
// Only the gate matters here: the frame's first piece shows that the frame was drawn.
vi.mock("@/components/admin/ConfirmDialog", () => ({ ConfirmProvider: () => createElement("p", null, "Admin frame"), useConfirm: () => vi.fn() }));

/** Convex's own sign-in state, following the same session. */
function useAuth() {
  const person = useSyncExternalStore((listener) => { session.listeners.add(listener); return () => session.listeners.delete(listener); }, () => session.person);
  const fetchAccessToken = useCallback(async () => { await new Promise((resolve) => setTimeout(resolve, 30)); return token(person); }, [person]);
  return { isLoading: false, isAuthenticated: true, fetchAccessToken };
}

const NO_ACCESS = "No access";
const FRAME = "Admin frame";
const CHANGED = "access has changed";
let root: Root;
let client: ConvexReactClient;
let watch: MutationObserver;
/** Everything the screen has said since the last look. */
let said: string[] = [];
const until = (words: string) => vi.waitFor(() => expect(document.body.textContent).toContain(words), { timeout: 4_000, interval: 5 });
/** Whatever follows a first draw, too. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 100));

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", false);
  said = [];
  watch = new MutationObserver(() => said.push(document.body.textContent ?? ""));
  watch.observe(document.body, { childList: true, subtree: true, characterData: true });
  client = new ConvexReactClient("https://stand-in.convex.cloud", { webSocketConstructor: StandInSocket as unknown as typeof WebSocket, unsavedChangesWarning: false });
  root = createRoot(document.body.appendChild(document.createElement("div")));
});
afterEach(async () => {
  watch.disconnect();
  root.unmount();
  await client.close();
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

async function switchPerson(before: ShellRole, after: ShellRole) {
  access.first = staffAccessFor(before, "first@example.com");
  access.second = staffAccessFor(after, "second@example.com");
  session.person = "first";
  root.render(createElement(ConvexProviderWithAuth, { client, useAuth }, createElement(AdminShell, null, "Page")));
  await until(before ? FRAME : NO_ACCESS);
  await settle();
  session.person = "second";
  for (const listener of session.listeners) listener();
  await until("Connecting");
  said = [];
  await until(after ? FRAME : NO_ACCESS);
  await settle();
  return said.join("\n");
}

it("an owner who takes over from someone without access never sees that refusal", async () => {
  const seen = await switchPerson(null, "owner");
  expect(seen).not.toContain(NO_ACCESS);
  expect(seen).not.toContain("first@example.com");
});

it("someone without access who takes over from an owner never sees the admin, nor a change they never had", async () => {
  const seen = await switchPerson("owner", null);
  expect(seen).not.toContain(FRAME);
  expect(seen).not.toContain(CHANGED);
  expect(seen).toContain("second@example.com");
});
