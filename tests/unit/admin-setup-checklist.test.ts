// @vitest-environment happy-dom
import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const facts = vi.hoisted(() => ({ value: {} as Record<string, unknown> }));
const setUse = vi.hoisted(() => vi.fn());
vi.mock("convex/react", () => ({ useQuery: () => facts.value, useAction: () => vi.fn(), useMutation: () => setUse }));
vi.mock("@/components/admin/useChannelConfig", () => ({
  useChannelConfig: () => ({ state: "ready", retry: () => {}, channels: Object.fromEntries(["line", "facebook", "instagram", "whatsapp"].map((key) => [key, { configured: true, vars: {} }])) }),
}));
vi.mock("@/platform/link", () => ({ default: ({ children, href, ...props }: { children: ReactNode; href: string }) => createElement("a", { href, ...props }, children) }));
import { SetupChecklistCard } from "@/components/admin/SetupChecklist";
import { NotSwitchedOn } from "@/components/admin/NotSwitchedOn";
import { hotelPanel } from "@/components/admin/admin-routes";

const allDone = {
  profileSaved: true, villaReady: true, aiProblem: null, email: true, stripe: true, messagingImageSecret: true, icalSynced: true,
  channelsReplied: { line: true, facebook: true, instagram: true, whatsapp: true },
  channelsAi: { line: false, facebook: false, instagram: false, whatsapp: false }, metaAppId: false,
  ownCancellationPolicy: true, reviewsLink: true, mapsLink: true, paymentMethods: ["card"],
  spaReady: true, therapistReady: true, productsReady: true, bankAccount: true, notUsed: [] as string[],
};

let root: Root;
let host: HTMLDivElement;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});
const render = async () => act(async () => root.render(createElement(SetupChecklistCard)));
/** The steps in sight: those under a job, outside every fold. */
const visibleRows = () => [...host.querySelectorAll(":scope > details > section > ul > li")].map((row) => row.textContent);
const fold = (name: string) => host.querySelector<HTMLDetailsElement>(`[data-testid="setup-checklist-${name}"]`);

describe("setup checklist", () => {
  it("shows remaining work first and folds completed steps behind a count (N05)", async () => {
    facts.value = { ...allDone, icalSynced: false };
    await render();
    const rows = visibleRows();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toContain("Another site’s calendar connected");
    const completed = host.querySelector<HTMLDetailsElement>('[data-testid="setup-checklist-completed"]')!;
    expect(completed.open).toBe(false);
    expect(completed.querySelector("summary")?.textContent).toBe("Completed (14)");
    // Diagnostics stay reachable in the line for whoever looks after the website.
    expect(fold("developer")!.open).toBe(false);
    expect(fold("developer")!.textContent).toContain("Send test email");
  });

  it("lists the guest facts that are still to fill in, each with where to fill it (314)", async () => {
    facts.value = { ...allDone, ownCancellationPolicy: false, reviewsLink: false, paymentMethods: [] };
    await render();
    expect(visibleRows()).toHaveLength(3);
    expect(host.querySelector('a[href="/admin/settings?tab=guestPayments"]')).not.toBeNull();
    expect(host.querySelector('a[href="/admin/settings?tab=website"]')).not.toBeNull();
  });

  it("links the calendar step straight to the hotel's Calendar links panel (N04)", async () => {
    facts.value = { ...allDone, icalSynced: false };
    await render();
    expect(host.querySelector('a[href="/admin/hotel?panel=ota-calendars"]')?.textContent).toBe("Calendar links");
    expect(hotelPanel("ota-calendars")).toBe("ota-calendars");
    expect(hotelPanel("ota-calendars ")).toBeNull();
    expect(hotelPanel(null)).toBeNull();
  });

  it("lists every step once setup is complete, with no Completed fold-out", async () => {
    facts.value = allDone;
    await render();
    expect(visibleRows()).toHaveLength(15);
    expect(fold("developer")!.querySelectorAll("li")).toHaveLength(5);
    expect(host.querySelector('[data-testid="setup-checklist-completed"]')).toBeNull();
  });

  it("asks for META_APP_ID only where the AI answers on an app Meta runs", async () => {
    facts.value = { ...allDone, channelsAi: { line: true, facebook: false, instagram: false, whatsapp: false } };
    await render();
    expect(host.textContent).not.toContain("META_APP_ID");
    facts.value = { ...allDone, channelsAi: { line: false, facebook: true, instagram: false, whatsapp: false } };
    await render();
    expect(visibleRows()).toEqual([]);
    expect(fold("developer")!.querySelector("summary")?.textContent).toContain("1 to do");
    expect(fold("developer")!.textContent).toContain("Set META_APP_ID in Convex.");
  });

  it("lists what is left by job, and no variable name outside the folded line (171)", async () => {
    facts.value = { ...allDone, spaReady: false, productsReady: false, paymentMethods: [], email: false };
    await render();
    expect([...host.querySelectorAll(":scope > details > section > h3")].map((title) => title.textContent)).toEqual(["Spa", "Shop", "Payments"]);
    expect([...host.querySelectorAll(":scope > details > section")].map((job) => job.textContent).join()).not.toMatch(/[A-Z]{3,}_/);
    expect(fold("developer")!.open).toBe(false);
  });

  it("leaves out what the resort says it does not use, and takes it back (171)", async () => {
    facts.value = { ...allDone, productsReady: false, spaReady: false, notUsed: ["products"] };
    await render();
    expect(visibleRows()).toEqual([expect.stringContaining("A spa service guests can book")]);
    expect(host.textContent).toContain("18 of 19 done");
    // One fold with a tick per step, not a button on every row.
    expect(fold("not-used")!.open).toBe(false);
    expect(fold("not-used")!.querySelector("summary")?.textContent).toBe("Steps you don’t use · 1 left out");
    const tick = (name: string) => [...fold("not-used")!.querySelectorAll("label")].find((label) => label.textContent === name)!.querySelector("input")!;
    expect([tick("A spa service guests can book").checked, tick("A product to sell").checked]).toEqual([false, true]);
    await act(async () => tick("A spa service guests can book").click());
    expect(setUse).toHaveBeenLastCalledWith({ item: "spa", used: false });
    await act(async () => tick("A product to sell").click());
    expect(setUse).toHaveBeenLastCalledWith({ item: "products", used: true });
    setUse.mockRejectedValueOnce(Object.assign(new Error("no"), { data: "Not for you." }));
    await act(async () => tick("A product to sell").click());
    expect(fold("not-used")!.querySelector('[role="alert"]')?.textContent).toBe("Not for you.");
    // A step every resort needs can't be left out.
    facts.value = { ...allDone, profileSaved: false };
    await render();
    expect(fold("not-used")).toBeNull();
  });

  it("lists what is not switched on, without any way to switch it (173)", async () => {
    const off = { customerVisit: false, healthRecords: true, taxDocuments: false, customerErase: false, staffPay: true, affiliateProgramme: false, guestInvites: true, partnerPortal: false, withholding: false, askAi: false, myTrip: false, receiptQr: false };
    facts.value = { ...allDone, switchedOn: off };
    await act(async () => root.render(createElement(NotSwitchedOn)));
    const text = host.textContent!;
    expect(host.querySelector("summary")?.textContent).toBe("Not switched on (11)");
    expect(text).not.toContain("Staff pay");
    // Off without the page or programme it needs, whatever its own switch says.
    expect(text).toContain("Health answers");
    expect(text).toContain("A guest sends a friend an offer. Needs the affiliate programme.");
    expect(text).not.toMatch(/[A-Z]{3,}_/);
    expect(host.querySelectorAll("button, input, a")).toHaveLength(0);
  });
});
