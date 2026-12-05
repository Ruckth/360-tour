// @vitest-environment happy-dom
// The one leave-page guard (NAV-14/15) on the real router and navigation adapter. Browser history,
// because memory history never blocks Back/Forward and has no beforeunload handling.
import { act, createElement, useEffect, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  createBrowserHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
  type RouterHistory,
} from "@tanstack/react-router";
import { ConfirmProvider } from "@/components/admin/ConfirmDialog";
import { hasDirtyUnsavedGuard, UnsavedChangesBlocker, useUnsavedGuard } from "@/hooks/use-unsaved-guard";
import Link from "@/platform/link";
import { useRouter } from "@/platform/navigation";
import { parseUrlSearch, stringifyUrlSearch } from "@/platform/search";

type PlatformRouter = ReturnType<typeof useRouter>;
const page = { nested: false, search: true };
let platformRouter: PlatformRouter;
let setDirty: (dirty: boolean) => void;
let confirmDiscard: () => Promise<boolean>;

function Shell() {
  const current = useRouter();
  useEffect(() => {
    platformRouter = current;
  });
  return createElement(
    ConfirmProvider,
    null,
    createElement(UnsavedChangesBlocker),
    createElement("nav", null, createElement(Link, { href: "/admin/hotel" }, "Hotel bookings")),
    createElement(Outlet),
  );
}

function NestedGuard() {
  useUnsavedGuard(true);
  return null;
}

function Editor() {
  const [text, setText] = useState("");
  const [forced, setForced] = useState<boolean | null>(null);
  const dirty = forced ?? text !== "";
  const guard = useUnsavedGuard(dirty, { search: page.search });
  useEffect(() => {
    setDirty = setForced;
    confirmDiscard = guard.confirmDiscard;
  }, [guard.confirmDiscard]);
  return createElement(
    "main",
    null,
    createElement("h1", null, "Editor"),
    createElement("input", { "aria-label": "Note", value: text, onChange: (event: { target: { value: string } }) => setText(event.target.value) }),
    page.nested && dirty ? createElement(NestedGuard) : null,
  );
}

let history: RouterHistory;
function adminRouter() {
  const root = createRootRoute({ component: Shell });
  const editor = createRoute({ getParentRoute: () => root, path: "/admin/editor", component: Editor });
  const hotel = createRoute({ getParentRoute: () => root, path: "/admin/hotel", component: () => createElement("h1", null, "Hotel bookings") });
  history = createBrowserHistory();
  return createRouter({
    routeTree: root.addChildren([editor, hotel]),
    history,
    parseSearch: parseUrlSearch,
    stringifySearch: stringifyUrlSearch,
  });
}

// Router transactions, effects, popstate and the confirm dialog all settle across a few turns.
async function settle() {
  for (let i = 0; i < 5; i++) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
}

const dialogs = () => document.querySelectorAll('[role="alertdialog"]');
const heading = () => document.querySelector("main h1, body > div h1")?.textContent ?? document.querySelector("h1")?.textContent;
const button = (text: string) => [...document.querySelectorAll<HTMLButtonElement>('[role="alertdialog"] button')].find((node) => node.textContent === text)!;
const unloadBlocked = () => !window.dispatchEvent(new Event("beforeunload", { cancelable: true }));

async function type(text: string) {
  const input = document.querySelector<HTMLInputElement>('input[aria-label="Note"]')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, text);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
const noteValue = () => document.querySelector<HTMLInputElement>('input[aria-label="Note"]')?.value;

async function clickSidebar() {
  await act(async () => document.querySelector<HTMLAnchorElement>('nav a[href="/admin/hotel"]')!.click());
  await settle();
}

let reactRoot: Root;
let router: ReturnType<typeof adminRouter>;
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  page.nested = false;
  page.search = true;
  const node = document.createElement("div");
  document.body.append(node);
  reactRoot = createRoot(node);
});
afterEach(async () => {
  await act(async () => reactRoot.unmount());
  history.destroy();
  document.body.innerHTML = "";
});

async function open(path = "/admin/editor") {
  window.history.replaceState(null, "", path);
  router = adminRouter();
  await act(async () => {
    await router.load();
    reactRoot.render(createElement(RouterProvider, { router }));
  });
  await settle();
  // A render error would show the router's error screen and make the checks below pass vacuously.
  expect(document.querySelector("h1")?.textContent, document.body.textContent?.slice(0, 300)).toBeTruthy();
}

describe("leaving a page with unsaved changes", () => {
  it("leaves without asking when nothing was typed", async () => {
    await open();
    expect(heading()).toBe("Editor");
    await clickSidebar();
    expect(dialogs()).toHaveLength(0);
    expect(router.state.location.pathname).toBe("/admin/hotel");
    expect(heading()).toBe("Hotel bookings");
  });

  it("asks once from a sidebar link, and Keep editing stays with the text", async () => {
    await open();
    await type("Late checkout");
    await clickSidebar();
    expect(dialogs()).toHaveLength(1);
    expect(dialogs()[0].textContent).toContain("Discard unsaved changes?");
    await act(async () => button("Keep editing").click());
    await settle();
    expect(dialogs()).toHaveLength(0);
    expect(router.state.location.pathname).toBe("/admin/editor");
    expect(window.location.pathname).toBe("/admin/editor");
    expect(noteValue()).toBe("Late checkout");
  });

  it("Discard completes the original navigation once, with no second prompt", async () => {
    await open();
    const entries = window.history.length;
    await type("Late checkout");
    await clickSidebar();
    await act(async () => button("Discard").click());
    await settle();
    expect(dialogs()).toHaveLength(0);
    expect(router.state.location.pathname).toBe("/admin/hotel");
    expect(heading()).toBe("Hotel bookings");
    expect(window.history.length).toBe(entries + 1);
  });

  it("Discard still lands when the work clears while the dialog is open", async () => {
    // A reply that finishes sending clears its draft while staff are reading the question.
    await open();
    await type("Late checkout");
    await clickSidebar();
    await act(async () => setDirty(false));
    expect(hasDirtyUnsavedGuard()).toBe(false);
    expect(dialogs()).toHaveLength(1);
    await act(async () => button("Discard").click());
    await settle();
    expect(router.state.location.pathname).toBe("/admin/hotel");
    expect(heading()).toBe("Hotel bookings");
  });

  it("blocks browser Back and Forward until Discard", async () => {
    window.history.replaceState(null, "", "/admin/hotel");
    await open("/admin/hotel");
    await act(async () => platformRouter.push("/admin/editor"));
    await settle();
    expect(heading()).toBe("Editor");
    await type("Late checkout");
    await act(async () => window.history.back());
    await settle();
    expect(dialogs()).toHaveLength(1);
    await act(async () => button("Keep editing").click());
    await settle();
    expect(router.state.location.pathname).toBe("/admin/editor");
    expect(window.location.pathname).toBe("/admin/editor");
    expect(noteValue()).toBe("Late checkout");
    await act(async () => window.history.back());
    await settle();
    await act(async () => button("Discard").click());
    await settle();
    expect(router.state.location.pathname).toBe("/admin/hotel");
    expect(heading()).toBe("Hotel bookings");

    // Forward into the editor is clean; typing there and going forward again asks.
    await act(async () => window.history.forward());
    await settle();
    expect(heading()).toBe("Editor");
    await act(async () => platformRouter.push("/admin/hotel"));
    await settle();
    await act(async () => window.history.back());
    await settle();
    await type("Second note");
    await act(async () => window.history.forward());
    await settle();
    expect(dialogs()).toHaveLength(1);
    await act(async () => button("Keep editing").click());
    await settle();
    expect(router.state.location.pathname).toBe("/admin/editor");
    expect(noteValue()).toBe("Second note");
  });

  it("asks before code navigates (⌘K, redirects), but not with ignoreBlocker", async () => {
    await open();
    await type("Late checkout");
    await act(async () => platformRouter.push("/admin/hotel"));
    await settle();
    expect(dialogs()).toHaveLength(1);
    await act(async () => button("Keep editing").click());
    await settle();
    expect(router.state.location.pathname).toBe("/admin/editor");
    // Save-then-navigate and closing after confirmDiscard() already asked.
    await act(async () => platformRouter.push("/admin/hotel", { ignoreBlocker: true }));
    await settle();
    expect(dialogs()).toHaveLength(0);
    expect(router.state.location.pathname).toBe("/admin/hotel");
    expect(heading()).toBe("Hotel bookings");
  });

  it("asks once when two nested guards are dirty", async () => {
    page.nested = true;
    await open();
    await type("Late checkout");
    await clickSidebar();
    expect(dialogs()).toHaveLength(1);
    await act(async () => button("Discard").click());
    await settle();
    expect(dialogs()).toHaveLength(0);
    expect(router.state.location.pathname).toBe("/admin/hotel");
  });

  it("asks for search-only changes unless the editor keeps its state across them", async () => {
    await open();
    await type("Late checkout");
    await act(async () => platformRouter.push("/admin/editor#notes"));
    await settle();
    expect(dialogs()).toHaveLength(0);
    await act(async () => platformRouter.push("/admin/editor?tab=rates"));
    await settle();
    expect(dialogs()).toHaveLength(1);
    await act(async () => button("Keep editing").click());
    await settle();
    expect(router.state.location.search).toEqual({});

    await act(async () => reactRoot.unmount());
    history.destroy();
    reactRoot = createRoot(document.body.appendChild(document.createElement("div")));
    page.search = false;
    await open();
    await type("Late checkout");
    await act(async () => platformRouter.push("/admin/editor?tab=rates"));
    await settle();
    expect(dialogs()).toHaveLength(0);
    expect(router.state.location.search).toEqual({ tab: "rates" });
    expect(noteValue()).toBe("Late checkout");
  });

  it("has the browser confirm reload or close only while dirty", async () => {
    await open();
    expect(unloadBlocked()).toBe(false);
    await type("Late checkout");
    expect(unloadBlocked()).toBe(true);
    expect(hasDirtyUnsavedGuard()).toBe(true);
    await type("");
    expect(unloadBlocked()).toBe(false);
    expect(hasDirtyUnsavedGuard()).toBe(false);
  });

  it("confirmDiscard asks once for repeated calls and answers true when clean", async () => {
    await open();
    expect(await confirmDiscard()).toBe(true);
    await type("Late checkout");
    let first!: Promise<boolean>;
    let second!: Promise<boolean>;
    await act(async () => {
      first = confirmDiscard();
      second = confirmDiscard();
    });
    expect(first).toBe(second);
    expect(dialogs()).toHaveLength(1);
    await act(async () => button("Keep editing").click());
    expect(await first).toBe(false);
    await act(async () => {
      first = confirmDiscard();
    });
    await act(async () => button("Discard").click());
    expect(await first).toBe(true);
  });
});
