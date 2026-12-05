// @vitest-environment happy-dom
// Opening another admin page must register at once: a top bar from the first frame, the current page
// kept on screen until the next one renders, then focus on the new page's heading. The real router,
// navigation adapter and link are used, laid out like the admin shell (sidebar outside <main>).
import { act, createElement, useLayoutEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
  useRouterState,
} from "@tanstack/react-router";
import { AdminMain, NAV_PROGRESS_FADE_MS, NAV_PROGRESS_MIN_MS } from "@/components/admin/AdminMain";
import Link from "@/platform/link";
import { parseUrlSearch, stringifyUrlSearch } from "@/platform/search";

const SLOW_MS = 400;
const LABELS: Record<string, string> = {
  "/admin/chats": "Chats",
  "/admin/hotel": "Hotel bookings",
  "/admin/slow": "Slow page",
  "/admin/filter": "Filtered list",
  "/admin/staff/calendar": "Staff bookings",
  "/admin/staff/roster": "Staff bookings",
  "/admin/autofocus": "Search",
};

type Frame = { pathname: string; status: string; bar: string | null; busy: string | null };
let frames: Frame[] = [];

/** Records every committed frame: where the router is heading, and whether the bar and aria-busy show. */
function FrameProbe() {
  const { pathname, status } = useRouterState({ select: (state) => ({ pathname: state.location.pathname, status: state.status }) });
  useLayoutEffect(() => {
    frames.push({
      pathname,
      status,
      bar: document.querySelector("[data-admin-nav-progress]")?.getAttribute("data-admin-nav-progress") ?? null,
      busy: document.querySelector("main")?.getAttribute("aria-busy") ?? null,
    });
  });
  return null;
}

/** Like AdminShell: the sidebar outside <main>; the header (with the page heading) and the phone tab bar inside it. */
function Shell({ heading }: { heading: boolean }) {
  const pathname = useRouterState({ select: (state) => state.location.pathname });
  return createElement("div", null,
    createElement(FrameProbe),
    createElement("nav", { "aria-label": "Sidebar" },
      createElement(Link, { href: "/admin/hotel" }, "Hotel bookings"),
      createElement(Link, { href: "/admin/slow" }, "Slow page"),
      createElement(Link, { href: "/admin/autofocus" }, "Search"),
    ),
    createElement(AdminMain, null,
      heading ? createElement("header", { "data-admin-chrome": "" }, createElement("h1", { tabIndex: -1 }, LABELS[pathname] ?? "Admin")) : null,
      createElement(Outlet),
      createElement("nav", { "aria-label": "Tab bar", "data-admin-chrome": "" }, createElement(Link, { href: "/admin/hotel" }, "Hotel tab")),
    ),
  );
}

function adminRouter(initial: string, { heading = true } = {}) {
  const root = createRootRoute({ component: () => createElement(Shell, { heading }) });
  const page = (path: string, text: string, options: object = {}) =>
    createRoute({ getParentRoute: () => root, path, component: () => createElement("p", null, text), ...options });
  const staff = createRoute({
    getParentRoute: () => root,
    path: "/admin/staff",
    // Like the Staff bookings tab strip: it stays mounted (and focused) across its tabs.
    component: () => createElement("div", null,
      createElement("button", { type: "button", id: "roster-tab", onClick: () => void router.navigate({ href: "/admin/staff/roster" }) }, "Roster"),
      createElement(Outlet)),
  });
  const router = createRouter({
    routeTree: root.addChildren([
      page("/admin/chats", "Chats page"),
      page("/admin/hotel", "Hotel page"),
      // Slow enough for the bar to be seen mid-load, and longer than its minimum time.
      page("/admin/slow", "Slow page body", { loader: () => new Promise((resolve) => setTimeout(resolve, SLOW_MS)) }),
      // A loader keyed on the search params makes a search-only update pending too.
      page("/admin/filter", "Filtered list", {
        loaderDeps: ({ search }: { search: Record<string, unknown> }) => ({ q: search.q }),
        loader: () => new Promise((resolve) => setTimeout(resolve, 150)),
      }),
      page("/admin/autofocus", "", { component: () => createElement("input", { "aria-label": "Find", autoFocus: true }) }),
      staff.addChildren([
        createRoute({ getParentRoute: () => staff, path: "/calendar", component: () => createElement("p", null, "Calendar") }),
        createRoute({ getParentRoute: () => staff, path: "/roster", component: () => createElement("p", null, "Roster") }),
      ]),
    ]),
    history: createMemoryHistory({ initialEntries: [initial] }),
    defaultPreload: "intent",
    parseSearch: parseUrlSearch,
    stringifySearch: stringifyUrlSearch,
  });
  return router;
}

async function wait(ms: number) {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms));
  });
}

const bar = () => document.querySelector<HTMLElement>("[data-admin-nav-progress]");
const main = () => document.querySelector("main")!;
const sidebarLink = (name: string) =>
  [...document.querySelectorAll<HTMLAnchorElement>("nav[aria-label=Sidebar] a")].find((link) => link.textContent === name)!;
const hasText = (text: string) => document.body.textContent?.includes(text) ?? false;

let reactRoot: Root;
let reducedMotion = false;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  reducedMotion = false;
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query === "(prefers-reduced-motion: reduce)" && reducedMotion,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
  frames = [];
  const node = document.createElement("div");
  document.body.append(node);
  reactRoot = createRoot(node);
});
afterEach(async () => {
  await act(async () => {
    reactRoot.unmount();
  });
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

/** `cold`: mount before the router has loaded, as a client-only first visit does. */
async function open(initial: string, options?: { heading?: boolean; cold?: boolean }) {
  const router = adminRouter(initial, options);
  await act(async () => {
    if (!options?.cold) await router.load();
    reactRoot.render(createElement(RouterProvider, { router }));
  });
  await wait(0);
  // A render error would show the router's error screen and make every check below pass vacuously.
  expect(main(), document.body.textContent?.slice(0, 300)).not.toBeNull();
  frames = [];
  return router;
}

async function click(element: HTMLElement) {
  await act(async () => {
    element.click();
  });
}

describe("the top progress bar", () => {
  it("shows from the first frame of a page change, with the current page kept on screen until the next renders", async () => {
    await open("/admin/chats");
    expect(hasText("Chats page")).toBe(true);
    expect(bar()).toBeNull();
    expect(main().hasAttribute("aria-busy")).toBe(false);

    await click(sidebarLink("Slow page"));
    // The very first frame heading for the new page (when the sidebar highlight moves) shows the bar.
    expect(frames.find((frame) => frame.pathname === "/admin/slow")).toMatchObject({ bar: "loading", busy: "true" });
    await wait(SLOW_MS / 2);
    expect(bar()?.dataset.adminNavProgress).toBe("loading");
    expect(main().getAttribute("aria-busy")).toBe("true");
    expect(hasText("Chats page")).toBe(true);
    expect(hasText("Slow page body")).toBe(false);

    await wait(SLOW_MS);
    expect(hasText("Slow page body")).toBe(true);
    expect(main().hasAttribute("aria-busy")).toBe(false);
    // Loading took longer than the minimum, so the bar finishes at once and fades out.
    expect(bar()?.dataset.adminNavProgress).toBe("done");
    await wait(NAV_PROGRESS_FADE_MS + 100);
    expect(bar()).toBeNull();
  });

  it("stays at least its minimum time when the next page renders at once, so it never flickers", async () => {
    await open("/admin/chats");
    await click(sidebarLink("Hotel bookings"));
    await wait(0);
    expect(hasText("Hotel page")).toBe(true);
    expect(main().hasAttribute("aria-busy")).toBe(false);
    expect(bar()?.dataset.adminNavProgress).toBe("loading");

    await wait(NAV_PROGRESS_MIN_MS / 2);
    expect(bar()?.dataset.adminNavProgress).toBe("loading");
    await wait(NAV_PROGRESS_MIN_MS / 2 + 100);
    expect(bar()?.dataset.adminNavProgress).toBe("done");
    await wait(NAV_PROGRESS_FADE_MS + 100);
    expect(bar()).toBeNull();
  });

  it("never shows for search-only updates such as filters, a chosen chat or typing in search", async () => {
    const router = await open("/admin/filter");
    await act(async () => {
      void router.navigate({ href: "/admin/filter?q=villa" });
    });
    await wait(300);
    expect(router.state.location.search).toMatchObject({ q: "villa" });
    expect(hasText("Filtered list")).toBe(true);
    // The router was busy with the search update, yet no frame showed the bar or marked the page busy.
    expect(frames.some((frame) => frame.status === "pending")).toBe(true);
    expect(frames.filter((frame) => frame.bar !== null || frame.busy !== null)).toEqual([]);
  });

  it("is a still, full-width bar with reduced motion, and disappears without fading", async () => {
    reducedMotion = true;
    await open("/admin/chats");
    await click(sidebarLink("Slow page"));
    expect(bar()?.dataset.reducedMotion).toBe("true");
    expect(bar()?.firstElementChild?.className).not.toMatch(/animate|transition/);

    await wait(SLOW_MS + 100);
    expect(hasText("Slow page body")).toBe(true);
    expect(bar()).toBeNull();
  });

  it("animates and fades without reduced motion", async () => {
    await open("/admin/chats");
    await click(sidebarLink("Slow page"));
    expect(bar()?.dataset.reducedMotion).toBeUndefined();
    expect(bar()?.firstElementChild?.className).toMatch(/animate-\[admin-nav-progress/);
  });
});

describe("focus after a page change", () => {
  it.each([false, true])("stays put on first load (mounted before loading: %s)", async (cold) => {
    await open("/admin/chats", { cold });
    expect(hasText("Chats page")).toBe(true);
    expect(document.activeElement).toBe(document.body);
  });

  it("moves to the new page's heading after a sidebar click, without scrolling", async () => {
    await open("/admin/chats");
    const focus = vi.spyOn(HTMLElement.prototype, "focus");
    sidebarLink("Hotel bookings").focus();
    focus.mockClear();
    await click(sidebarLink("Hotel bookings"));
    await wait(0);
    expect(hasText("Hotel page")).toBe(true);
    const heading = main().querySelector("h1")!;
    expect(document.activeElement).toBe(heading);
    expect(heading.textContent).toBe("Hotel bookings");
    expect(heading.tabIndex).toBe(-1);
    expect(focus).toHaveBeenCalledWith({ preventScroll: true });
    focus.mockRestore();
  });

  it("moves from the admin's own tab bar inside <main> as from the sidebar", async () => {
    await open("/admin/chats");
    const tab = document.querySelector<HTMLAnchorElement>("nav[aria-label='Tab bar'] a")!;
    tab.focus();
    await click(tab);
    await wait(0);
    expect(hasText("Hotel page")).toBe(true);
    expect(document.activeElement).toBe(main().querySelector("h1"));
  });

  it("stays on a part of the page that stayed mounted, such as a tab strip", async () => {
    await open("/admin/staff/calendar");
    const tab = document.querySelector<HTMLButtonElement>("#roster-tab")!;
    tab.focus();
    await click(tab);
    await wait(0);
    expect(hasText("Roster")).toBe(true);
    expect(document.activeElement).toBe(tab);
  });

  it("stays on a field the new page focused itself", async () => {
    await open("/admin/chats");
    await click(sidebarLink("Search"));
    await wait(0);
    expect(document.activeElement?.getAttribute("aria-label")).toBe("Find");
  });

  it("moves to <main> when the page has no heading", async () => {
    await open("/admin/chats", { heading: false });
    await click(sidebarLink("Hotel bookings"));
    await wait(0);
    expect(hasText("Hotel page")).toBe(true);
    expect(document.activeElement).toBe(main());
    expect(main().tabIndex).toBe(-1);
  });
});
