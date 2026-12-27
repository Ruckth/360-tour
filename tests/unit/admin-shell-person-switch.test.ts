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

const encode = (value: unknown) => btoa(JSON.stringify(value)).replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_");
const token = (person: string) => {
  const now = Math.floor(Date.now() / 1000);
  return `${encode({ alg: "none" })}.${encode({ sub: person, iat: now, exp: now + 3600 })}.x`;
};
const access: Record<string, unknown> = {};

type ClientMessage = { type: string; tokenType?: string; value?: string; baseVersion?: number; newVersion?: number; modifications?: { type: string; queryId: number; udfPath: string }[] };
/** The part of Convex's sync protocol this needs: one answer per message, in the order they arrived. */
class StandInSocket {
  static OPEN = 1;
  readyState = 0;
  onopen?: () => void;
  onmessage?: (message: { data: string }) => void;
  onclose?: (event: object) => void;
  private version = { querySet: 0, identity: 0, ts: btoa("\0".repeat(8)) };
  private person: string | null = null;
  private asked = new Map<number, string>();
  private answered = new Map<number, string>();
  private work = Promise.resolve();
  constructor() { setTimeout(() => { this.readyState = 1; this.onopen?.(); }, 0); }
  send(data: string) {
    this.work = this.work.then(async () => {
      await new Promise((resolve) => setTimeout(resolve, 15));
      this.handle(JSON.parse(data) as ClientMessage);
    });
  }
  private handle(message: ClientMessage) {
    const startVersion = { ...this.version };
    if (message.type === "Authenticate") {
      this.person = message.tokenType === "None" ? null : (JSON.parse(atob(message.value!.split(".")[1])) as { sub: string }).sub;
      this.version.identity = message.baseVersion! + 1;
    } else if (message.type === "ModifyQuerySet") {
      this.version.querySet = message.newVersion!;
      for (const change of message.modifications!) {
        if (change.type === "Add") this.asked.set(change.queryId, change.udfPath);
        else this.asked.delete(change.queryId);
      }
    } else return;
    const modifications = [...this.asked].flatMap(([queryId, path]) => {
      const value = path === "auth/staffAccess:myAccess" ? access[this.person ?? "nobody"] ?? null : null;
      if (this.answered.get(queryId) === JSON.stringify(value)) return [];
      this.answered.set(queryId, JSON.stringify(value));
      return [{ type: "QueryUpdated", queryId, value, logLines: [], journal: null }];
    });
    this.version.ts = btoa("\x01" + "\0".repeat(7));
    this.onmessage?.({ data: JSON.stringify({ type: "Transition", startVersion, endVersion: { ...this.version }, modifications }) });
  }
  close() { this.readyState = 3; this.onclose?.({ code: 1000, reason: "" }); }
}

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
