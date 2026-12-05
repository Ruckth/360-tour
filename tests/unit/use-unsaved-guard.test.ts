// @vitest-environment happy-dom
// The one leave-page guard (NAV-14/15) on the real router and navigation adapter. Browser history,
// because memory history never blocks Back/Forward and has no beforeunload handling.
import { act, createElement, useEffect, useState } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Id } from "convex/_generated/dataModel";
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
import { useStayCheckout } from "@/components/admin/stay-spa";
import { useAdminChatNavigation } from "@/components/admin/useAdminChatNavigation";
import { hasDirtyUnsavedGuard, markUnsavedWork, UnsavedChangesBlocker, useUnsavedGuard } from "@/hooks/use-unsaved-guard";
import Link from "@/platform/link";
import { useRouter } from "@/platform/navigation";
import { parseUrlSearch, stringifyUrlSearch } from "@/platform/search";

// Opening a stay's checkout is one mutation; the test decides when it answers.
const checkout = vi.hoisted(() => ({ open: (async () => undefined) as (args: unknown) => Promise<unknown> }));
vi.mock("convex/react", () => ({ useMutation: () => (args: unknown) => checkout.open(args) }));

type PlatformRouter = ReturnType<typeof useRouter>;
const page = { nested: false, search: true as boolean | string[], sheet: false };
let platformRouter: PlatformRouter;
let setDirty: (dirty: boolean) => void;
let confirmDiscard: () => Promise<boolean>;
let takePayment: (alreadyAsked: boolean) => Promise<string[]>;
let saveSheet: () => Promise<void>;
let typeInSheet: (text: string) => void;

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

let chats: ReturnType<typeof useAdminChatNavigation>;
/** Chats with a follow-up form holding typed text: only opening another chat closes it. */
function ChatsPage() {
  const navigation = useAdminChatNavigation(false);
  useUnsavedGuard(true, { search: ["session"] });
  useEffect(() => {
    chats = navigation;
  });
  return createElement("h1", null, "Chats");
}

/** A sheet with its own unsaved fields, saved by a mutation the test answers (the Stock sheets). */
function Sheet({ onSaved }: { onSaved: () => void }) {
  const [text, setText] = useState("");
  useUnsavedGuard(text !== "");
  useEffect(() => {
    typeInSheet = setText;
    saveSheet = async () => {
      await checkout.open({ sheet: text });
      onSaved();
    };
  }, [text, onSaved]);
  return createElement("aside", null, "Sheet");
}

function Editor() {
  const [text, setText] = useState("");
  const [forced, setForced] = useState<boolean | null>(null);
  const dirty = forced ?? text !== "";
  const guard = useUnsavedGuard(dirty, { search: page.search });
  const openCheckout = useStayCheckout();
  const [sheetOpen, setSheetOpen] = useState(page.sheet);
  useEffect(() => {
    setDirty = setForced;
    confirmDiscard = guard.confirmDiscard;
    takePayment = (alreadyAsked) => openCheckout("booking-1" as Id<"bookings">, { skipPrompt: alreadyAsked ? markUnsavedWork() : undefined });
  }, [guard.confirmDiscard, openCheckout]);
  return createElement(
    "main",
    null,
    createElement("h1", null, "Editor"),
    createElement("input", { "aria-label": "Note", value: text, onChange: (event: { target: { value: string } }) => setText(event.target.value) }),
    page.nested && dirty ? createElement(NestedGuard) : null,
    sheetOpen
      ? createElement(Sheet, {
          onSaved: () => {
            // As the Stock pages do: close the saved sheet first, so only other unsaved work asks.
            flushSync(() => setSheetOpen(false));
            platformRouter.push("/admin/hotel", { onlyWhileOn: "/admin/editor" });
          },
        })
      : null,
  );
}

let history: RouterHistory;
function adminRouter() {
  const root = createRootRoute({ component: Shell });
  const editor = createRoute({ getParentRoute: () => root, path: "/admin/editor", component: Editor });
  const hotel = createRoute({ getParentRoute: () => root, path: "/admin/hotel", component: () => createElement("h1", null, "Hotel bookings") });
  const reports = createRoute({ getParentRoute: () => root, path: "/admin/reports", component: () => createElement("h1", null, "Reports") });
  const till = createRoute({ getParentRoute: () => root, path: "/admin/checkout", component: () => createElement("h1", null, "Checkout") });
  const chatsPage = createRoute({ getParentRoute: () => root, path: "/admin/chats", component: ChatsPage });
  history = createBrowserHistory();
  return createRouter({
    routeTree: root.addChildren([editor, hotel, reports, till, chatsPage]),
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
  page.sheet = false;
  checkout.open = async () => ({ orderId: "order-1", skipped: [] });
  const node = document.createElement("div");
  document.body.append(node);
  reactRoot = createRoot(node);
});
afterEach(async () => {
  await act(async () => reactRoot.unmount());
  history.destroy();
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
const address = () => ({ router: router.state.location.pathname, browser: window.location.pathname });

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

  it("a second Back while the question is open stays put, and the address always matches the page", async () => {
    window.history.replaceState(null, "", "/admin/hotel");
    await open("/admin/hotel");
    await act(async () => platformRouter.push("/admin/reports"));
    await settle();
    await act(async () => platformRouter.push("/admin/editor"));
    await settle();
    await type("Late checkout");
    // Each press is its own task, as in a browser.
    await act(async () => window.history.back());
    await act(async () => window.history.back());
    await settle();
    expect(dialogs()).toHaveLength(1);
    expect(address()).toEqual({ router: "/admin/editor", browser: "/admin/editor" });
    await act(async () => button("Keep editing").click());
    await settle();
    expect(address()).toEqual({ router: "/admin/editor", browser: "/admin/editor" });
    expect(noteValue()).toBe("Late checkout");

    await act(async () => window.history.back());
    await act(async () => window.history.back());
    await settle();
    expect(dialogs()).toHaveLength(1);
    await act(async () => button("Discard").click());
    await settle();
    expect(dialogs()).toHaveLength(0);
    // The Back that asked: one page back, where the browser and the router both are.
    expect(address()).toEqual({ router: "/admin/reports", browser: "/admin/reports" });
    expect(heading()).toBe("Reports");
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

    // Only the named params close it (Chats: searching keeps the open chat's form).
    await act(async () => reactRoot.unmount());
    history.destroy();
    reactRoot = createRoot(document.body.appendChild(document.createElement("div")));
    page.search = ["session"];
    await open("/admin/editor?session=a");
    await type("Late checkout");
    await act(async () => platformRouter.replace("/admin/editor?session=a&q=villa"));
    await settle();
    expect(dialogs()).toHaveLength(0);
    expect(router.state.location.search).toEqual({ session: "a", q: "villa" });
    await act(async () => platformRouter.replace("/admin/editor?session=b&q=villa"));
    await settle();
    expect(dialogs()).toHaveLength(1);
    await act(async () => button("Keep editing").click());
    await settle();
    expect(router.state.location.search).toEqual({ session: "a", q: "villa" });
  });

  it("asks before a full URL leaves the app, then lets the browser go without asking again", async () => {
    await open();
    await type("Late checkout");
    const navigate = vi.spyOn(router, "navigate").mockResolvedValue(undefined);
    await act(async () => platformRouter.push("https://example.com/help"));
    await settle();
    expect(dialogs()).toHaveLength(1);
    await act(async () => button("Keep editing").click());
    await settle();
    expect(navigate).not.toHaveBeenCalled();
    await act(async () => platformRouter.push("https://example.com/help"));
    await settle();
    await act(async () => button("Discard").click());
    await settle();
    expect(navigate).toHaveBeenCalledExactlyOnceWith({ href: "https://example.com/help", replace: false, ignoreBlocker: true });
  });

  it("has the browser confirm reload or close only while dirty", async () => {
    // TanStack's history keeps its beforeunload listener for the page's lifetime; only whether it
    // prevents unloading changes.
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

  it("opening checkout late still asks about a note typed while it opened", async () => {
    const order = deferred<unknown>();
    checkout.open = () => order.promise;
    await open();
    let opening!: Promise<string[]>;
    // The booking sheet had nothing to ask about, so the bypass covers nothing typed later.
    await act(async () => {
      opening = takePayment(true);
    });
    await type("Late checkout");
    await act(async () => {
      order.resolve({ orderId: "order-1", skipped: [] });
      await opening;
    });
    await settle();
    expect(dialogs()).toHaveLength(1);
    await act(async () => button("Keep editing").click());
    await settle();
    expect(address()).toEqual({ router: "/admin/editor", browser: "/admin/editor" });
    expect(noteValue()).toBe("Late checkout");
  });

  it("opens checkout without a second question for work the sheet already asked about", async () => {
    await open();
    await type("Late checkout");
    await act(async () => {
      await takePayment(true);
    });
    await settle();
    expect(dialogs()).toHaveLength(0);
    expect(router.state.location.pathname).toBe("/admin/checkout");
    expect(heading()).toBe("Checkout");
  });

  it("a checkout that opens after staff left the page leaves them where they are", async () => {
    const order = deferred<unknown>();
    checkout.open = () => order.promise;
    await open();
    let opening!: Promise<string[]>;
    await act(async () => {
      opening = takePayment(false);
    });
    await clickSidebar();
    expect(heading()).toBe("Hotel bookings");
    await act(async () => {
      order.resolve({ orderId: "order-1", skipped: [] });
      await opening;
    });
    await settle();
    expect(router.state.location.pathname).toBe("/admin/hotel");
    expect(dialogs()).toHaveLength(0);
  });

  it("a saved sheet closes before its page moves on, so only other unsaved work asks", async () => {
    page.sheet = true;
    await open();
    await act(async () => typeInSheet("12 towels"));
    await act(async () => {
      await saveSheet();
    });
    await settle();
    expect(dialogs()).toHaveLength(0);
    expect(heading()).toBe("Hotel bookings");

    // A note typed while the sheet saved is still asked about.
    await act(async () => reactRoot.unmount());
    history.destroy();
    reactRoot = createRoot(document.body.appendChild(document.createElement("div")));
    const saved = deferred<unknown>();
    checkout.open = () => saved.promise;
    await open();
    await act(async () => typeInSheet("12 towels"));
    let saving!: Promise<void>;
    await act(async () => {
      saving = saveSheet();
    });
    await type("Late checkout");
    await act(async () => {
      saved.resolve(null);
      await saving;
    });
    await settle();
    expect(dialogs()).toHaveLength(1);
    await act(async () => button("Keep editing").click());
    await settle();
    expect(address()).toEqual({ router: "/admin/editor", browser: "/admin/editor" });
    expect(noteValue()).toBe("Late checkout");
  });

  it("after Keep editing, Chats composes its next write and judges late results from the chat staff kept", async () => {
    await open("/admin/chats?session=a");
    await act(async () => chats.updateParams({ session: "b" }));
    await settle();
    expect(dialogs()).toHaveLength(1);
    await act(async () => button("Keep editing").click());
    await settle();
    expect(router.state.location.search).toEqual({ session: "a" });
    // A status change that finishes now may still move the queue on.
    expect(chats.isCurrentQuery("session=a")).toBe(true);
    // Searching keeps the open chat and its form, so it neither asks nor reopens chat b.
    await act(async () => chats.updateParams({ q: "villa" }));
    await settle();
    expect(dialogs()).toHaveLength(0);
    expect(router.state.location.search).toEqual({ session: "a", q: "villa" });
  });
});
