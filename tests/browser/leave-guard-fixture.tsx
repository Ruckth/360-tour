// The leave-page guard (NAV-14/15) on the real TanStack router, browser history and confirm dialog.
// Only a real browser queues Back/Forward and fires popstate later, which is where they can go wrong.
import { useLayoutEffect, useState, useSyncExternalStore } from "react";
import { createRoot } from "react-dom/client";
import {
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
  useBlocker,
  useRouterState,
} from "@tanstack/react-router";
import { ConfirmProvider, useConfirm } from "@/components/admin/ConfirmDialog";
import { DISCARD_CHANGES, STAYS_SIGNED_OUT } from "@/hooks/use-unsaved-guard";
import { parseUrlSearch, stringifyUrlSearch } from "@/platform/search";
// The real module, by path: "@/platform/navigation" is the fixtures' mock.
import { createGuardedHistory, useNavigationBlocker } from "../../src/platform/navigation";
import "@/app.css";

/** A value components follow, set from outside React. */
function flag() {
  let value = false;
  const listeners = new Set<() => void>();
  return {
    get: () => value,
    set(next: boolean) {
      value = next;
      listeners.forEach((listener) => listener());
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
// Typed text in the editor, reported up to the one blocker as the admin's guards are.
const dirty = flag();
// The person's sign-in ended by itself: nothing may leave their page (`UnsavedChangesBlocker`).
const signedOut = flag();
// Another TanStack blocker, mounted on request, that refuses any change of page.
const refusing = flag();

function Blocker() {
  const confirm = useConfirm();
  const unsaved = useSyncExternalStore(dirty.subscribe, dirty.get), stays = useSyncExternalStore(signedOut.subscribe, signedOut.get);
  // As in Chats: another page or another `session` loses the text, a search (`?q=`) keeps it.
  useNavigationBlocker(unsaved || stays, stays ? STAYS_SIGNED_OUT : {
    blocks: ({ pathChanges, changedSearch }) => pathChanges || changedSearch.includes("session"),
    ask: (signal) => confirm({ ...DISCARD_CHANGES, signal }),
  });
  return null;
}

function Editor() {
  const [text, setText] = useState("");
  useLayoutEffect(() => {
    dirty.set(text !== "");
    return () => dirty.set(false);
  }, [text]);
  return (
    <main className="grid gap-3 p-6">
      <h1>Editor</h1>
      <textarea aria-label="Draft" className="border p-2" value={text} onChange={(event) => setText(event.target.value)} />
    </main>
  );
}

/** The pages around the editor, each just its name. */
function Page() {
  const pathname = useRouterState({ select: (state) => state.location.pathname });
  return <main className="p-6"><h1>{pathname.slice(1, 2).toUpperCase() + pathname.slice(2)}</h1></main>;
}
function OtherBlocker() {
  useBlocker({ shouldBlockFn: ({ current, next }) => current.pathname !== next.pathname, enableBeforeUnload: false });
  return null;
}

function Root() {
  const refuse = useSyncExternalStore(refusing.subscribe, refusing.get);
  return (
    <ConfirmProvider>
      <Blocker />
      {refuse ? <OtherBlocker /> : null}
      <Outlet />
    </ConfirmProvider>
  );
}
const root = createRootRoute({ component: Root });
const routes = [
  createRoute({ getParentRoute: () => root, path: "/start", component: Page }),
  createRoute({ getParentRoute: () => root, path: "/hotel", component: Page }),
  createRoute({ getParentRoute: () => root, path: "/reports", component: Page }),
  createRoute({ getParentRoute: () => root, path: "/editor", component: Editor }),
];

// The app's paths, in this page's document (never reloaded, so the server never sees them).
window.history.replaceState(null, "", "/start");
const router = createRouter({
  routeTree: root.addChildren(routes),
  history: createGuardedHistory(),
  parseSearch: parseUrlSearch,
  stringifySearch: stringifyUrlSearch,
});
(window as unknown as { leaveGuard: unknown }).leaveGuard = { router, refusePageChanges: () => refusing.set(true), signOut: (out: boolean) => signedOut.set(out) };
createRoot(document.getElementById("root")!).render(<RouterProvider router={router} />);
