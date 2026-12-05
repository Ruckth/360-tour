// @vitest-environment happy-dom
// The app's link preloads its page on intent, like TanStack's <Link preload="intent">: on hover or
// focus after the router's 50 ms delay, at once on touch. Clicks keep anchor semantics. Real router.
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createMemoryHistory, createRootRoute, createRoute, createRouter, Outlet, RouterProvider } from "@tanstack/react-router";
import Link from "@/platform/link";
import { parseUrlSearch, stringifyUrlSearch } from "@/platform/search";

const loader = vi.fn<(context: { preload: boolean; location: { search: unknown } }) => null>(() => null);

function linkRouter() {
  const root = createRootRoute({ component: () => createElement(Outlet) });
  const home = createRoute({
    getParentRoute: () => root,
    path: "/",
    component: () => createElement("nav", null,
      createElement(Link, { href: "/target?tab=team" }, "Target"),
      createElement(Link, { href: "/target", target: "_blank" }, "New tab"),
      createElement(Link, { href: "/target", download: "" }, "Download"),
      createElement(Link, { href: "https://example.com/target" }, "Elsewhere"),
    ),
  });
  const target = createRoute({ getParentRoute: () => root, path: "/target", loader, component: () => createElement("h1", null, "Target page") });
  return createRouter({
    routeTree: root.addChildren([home, target]),
    history: createMemoryHistory({ initialEntries: ["/"] }),
    defaultPreload: "intent",
    parseSearch: parseUrlSearch,
    stringifySearch: stringifyUrlSearch,
  });
}

async function wait(ms: number) {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms));
  });
}

const link = (name: string) => [...document.querySelectorAll("a")].find((anchor) => anchor.textContent === name)!;
const hover = (element: Element) => act(() => {
  element.dispatchEvent(new MouseEvent("mouseover", { bubbles: true, relatedTarget: document.body }));
});
const leave = (element: Element) => act(() => {
  element.dispatchEvent(new MouseEvent("mouseout", { bubbles: true, relatedTarget: document.body }));
});

let reactRoot: Root;
let router: ReturnType<typeof linkRouter>;
beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  loader.mockClear();
  const node = document.createElement("div");
  document.body.append(node);
  reactRoot = createRoot(node);
  router = linkRouter();
  await act(async () => {
    await router.load();
    reactRoot.render(createElement(RouterProvider, { router }));
  });
  // A render error would show the router's error screen and make every check below pass vacuously.
  expect(link("Target"), document.body.textContent ?? "").toBeDefined();
});
afterEach(async () => {
  await act(async () => {
    reactRoot.unmount();
  });
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

describe("preloading on intent", () => {
  it("preloads the page, query included, once the pointer rests on the link for the router's delay", async () => {
    await hover(link("Target"));
    await wait(20);
    expect(loader).not.toHaveBeenCalled();
    await wait(60);
    expect(loader).toHaveBeenCalledOnce();
    expect(loader.mock.calls[0][0]).toMatchObject({ preload: true, location: { search: { tab: "team" } } });
  });

  it("cancels when the pointer leaves before the delay", async () => {
    await hover(link("Target"));
    await wait(20);
    await leave(link("Target"));
    await wait(80);
    expect(loader).not.toHaveBeenCalled();
  });

  it("preloads when keyboard focus reaches the link", async () => {
    await act(() => link("Target").focus());
    await wait(80);
    expect(loader).toHaveBeenCalledOnce();
    expect(loader.mock.calls[0][0].preload).toBe(true);
  });

  it("preloads at once on touch", async () => {
    await act(async () => {
      link("Target").dispatchEvent(new Event("touchstart", { bubbles: true }));
    });
    expect(loader).toHaveBeenCalledOnce();
  });

  it.each(["New tab", "Download", "Elsewhere"])("never preloads a link the browser opens: %s", async (name) => {
    await hover(link(name));
    await wait(80);
    expect(loader).not.toHaveBeenCalled();
  });
});

describe("clicking", () => {
  it("leaves modified clicks to the browser and opens the page on a plain click", async () => {
    let prevented = true;
    await act(async () => {
      prevented = !link("Target").dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, metaKey: true }));
    });
    expect(prevented).toBe(false);
    expect(router.state.location.pathname).toBe("/");

    await act(async () => {
      link("Target").click();
    });
    await wait(0);
    expect(router.state.location.pathname).toBe("/target");
    expect(router.state.location.search).toEqual({ tab: "team" });
    expect(document.querySelector("h1")?.textContent).toBe("Target page");
  });
});
