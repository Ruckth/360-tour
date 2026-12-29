// @vitest-environment happy-dom
import { act, createElement, useState } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";

const nav = vi.hoisted(() => ({ search: "new=1&tab=x", replace: vi.fn() }));
vi.mock("@/platform/navigation", () => ({
  usePathname: () => "/admin/hotel",
  useSearchParams: () => new URLSearchParams(nav.search),
  useRouter: () => ({ replace: nav.replace }),
}));
import { useOpenNewFromLink } from "@/components/admin/use-open-from-link";

describe("?new=1 (A04: 159)", () => {
  it("opens the form once the page is ready, drops only that parameter, and opens again when asked again", async () => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    const opened = vi.fn();
    let close = () => {};
    function Page({ ready }: { ready: boolean }) {
      const [form, setForm] = useState(false);
      useOpenNewFromLink(ready, () => { opened(); setForm(true); });
      close = () => setForm(false);
      return createElement("p", null, form ? "open" : "closed");
    }
    const host = document.createElement("div");
    const root = createRoot(host);
    const render = (ready: boolean) => act(async () => root.render(createElement(Page, { ready })));
    await render(false);
    expect(host.textContent).toBe("closed");
    expect(nav.replace).not.toHaveBeenCalled();
    await render(true);
    expect(host.textContent).toBe("open");
    expect(nav.replace).toHaveBeenCalledWith("/admin/hotel?tab=x", { scroll: false, ignoreBlocker: true, onlyWhileOn: "/admin/hotel" });
    nav.search = "tab=x";
    await act(async () => close());
    await render(true);
    expect(host.textContent).toBe("closed");
    nav.search = "new=1";
    await render(true);
    expect(host.textContent).toBe("open");
    expect(opened).toHaveBeenCalledTimes(2);
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  });
});
