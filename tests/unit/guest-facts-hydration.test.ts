// @vitest-environment happy-dom
import { act, createElement } from "react";
import { hydrateRoot } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

const profile = vi.hoisted(() => ({ value: undefined as unknown }));
vi.mock("convex/react", () => ({ useQuery: () => profile.value }));
import { useGuestFacts } from "@/lib/booking/use-guest-facts";

const Times = () => createElement("p", null, useGuestFacts()?.policy.checkInLocal ?? "not loaded");

afterEach(() => vi.unstubAllGlobals());

describe("guest facts while a page hydrates", () => {
  // The footer subscribes first, so a later part of the page can find the answer already there.
  it("renders what the server rendered first, then the live facts", async () => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    const host = document.createElement("div");
    host.innerHTML = renderToString(createElement(Times));
    profile.value = { guestPolicy: { checkInLocal: "15:00" }, siteMode: "demo", allInRates: false };
    const mismatches: unknown[] = [];
    const root = await act(async () => hydrateRoot(host, createElement(Times), { onRecoverableError: (error) => mismatches.push(error) }));
    expect(mismatches).toEqual([]);
    expect(host.textContent).toBe("15:00");
    await act(async () => root.unmount());
  });
});
