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
  useRouterState,
} from "@tanstack/react-router";
import { ConfirmProvider, useConfirm } from "@/components/admin/ConfirmDialog";
import { DISCARD_CHANGES } from "@/hooks/use-unsaved-guard";
import { parseUrlSearch, stringifyUrlSearch } from "@/platform/search";
// The real module, by path: "@/platform/navigation" is the fixtures' mock.
import { createGuardedHistory, useNavigationBlocker } from "../../src/platform/navigation";
import "@/app.css";

// Typed text in the editor, reported up to the one blocker as the admin's guards are.
let dirty = false;
const listeners = new Set<() => void>();
function setDirty(next: boolean) {
  dirty = next;
  listeners.forEach((listener) => listener());
}
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

function Blocker() {
  const confirm = useConfirm();
  const unsaved = useSyncExternalStore(subscribe, () => dirty);
  // As in Chats: another page or another `session` loses the text, a search (`?q=`) keeps it.
  useNavigationBlocker(unsaved, {
    blocks: ({ pathChanges, changedSearch }) => pathChanges || changedSearch.includes("session"),
    ask: (signal) => confirm({ ...DISCARD_CHANGES, signal }),
  });
  return null;
}

function Editor() {
  const [text, setText] = useState("");
  useLayoutEffect(() => {
    setDirty(text !== "");
    return () => setDirty(false);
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
const root = createRootRoute({
  component: () => (
    <ConfirmProvider>
      <Blocker />
      <Outlet />
    </ConfirmProvider>
  ),
});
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
(window as unknown as { leaveGuard: { router: typeof router } }).leaveGuard = { router };
createRoot(document.getElementById("root")!).render(<RouterProvider router={router} />);
