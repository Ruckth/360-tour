// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getFunctionName, type FunctionReference } from "convex/server";
import type { Id } from "convex/_generated/dataModel";
import { tierForSpend, TIER_FROM } from "convex/shared/customerValue";

const state = vi.hoisted(() => ({ value: undefined as unknown }));
vi.mock("convex/react", () => ({
  useQuery: (ref: FunctionReference<"query">) => {
    const name = getFunctionName(ref);
    if (name === "pos/customerValue:customerValue") return state.value;
    if (name === "settings/settings:publicProfile") return { businessName: "Baan Talay" };
    return undefined;
  },
}));

import { TierCard } from "@/components/admin/customers/TierCard";
import { staffDate } from "@/shared/format/dates";

const HOUR = 3_600_000;
const customerId = "cust_1" as Id<"customers">;
/** A counted summary as the server sends it to staff without finance access (`finance: null`). */
const value = (extra: Record<string, unknown> = {}) => ({
  counted: true, tier: "silver", tierAt: Date.UTC(2026, 2, 3), tierSpend: 6_680_000, spend: 6_680_000, stays: 9, autoStays: 0,
  lifecycle: "active", lastStay: "2026-11-14", lastVisit: "2026-11-14", stayStatus: "none", stayDate: null,
  partial: false, otherCurrency: false, updating: false, finance: null, ...extra,
});
const finance = { vip: true, score: 77, revenueScore: 63, retentionScore: 95, marginScore: 93, marginBps: 7600, marginCoverageBps: 1400, serviceRevenue: 1200000, coveredRevenue: 1200000, serviceCost: 288000 };

let root: Root;
let animate: ReturnType<typeof vi.fn>;
const originalAnimate = HTMLElement.prototype.animate;
const reducedMotion = (matches: boolean) => vi.spyOn(window, "matchMedia").mockImplementation((query: string) => ({ matches, media: query } as MediaQueryList));

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.clear();
  state.value = undefined;
  animate = vi.fn(() => ({ cancel: () => {}, finished: Promise.resolve() }));
  HTMLElement.prototype.animate = animate as never;
  reducedMotion(false);
  root = createRoot(document.body.appendChild(document.createElement("div")));
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = "";
  HTMLElement.prototype.animate = originalAnimate;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const render = (name = "Kai Tanaka") => act(async () => root.render(createElement(TierCard, { customerId, name })));
const card = () => document.querySelector<HTMLElement>('[data-testid="tier-card"]');
const infoButton = () => document.querySelector<HTMLButtonElement>('button[aria-label="Tier ladder for Kai Tanaka"]')!;
const ladder = () => document.querySelector<HTMLElement>('[role="dialog"]');
const openLadder = () => act(async () => infoButton().click());
/** Each ladder row: its status and what it says on the right. */
const rows = () => [...ladder()!.querySelectorAll<HTMLLIElement>('ul[aria-label="Tiers"] li')].map((li) => [li.dataset.status, li.lastElementChild?.textContent]);
const pressEscape = async () => {
  await act(async () => document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
  await act(async () => { await new Promise((done) => setTimeout(done, 20)); });
};
const flips = () => animate.mock.calls.filter(([keyframes]) => JSON.stringify(keyframes).includes("rotateY"));
/** Every element measures as the card does: 300 × 189 at the top left of the page. */
const stubBox = () => vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({ left: 0, top: 0, width: 300, height: 189, right: 300, bottom: 189, x: 0, y: 0, toJSON: () => ({}) } as DOMRect);
const tilted = () => card()!.hasAttribute("data-tilt");
const angle = (name: "--rx" | "--ry") => card()!.style.getPropertyValue(name);
const point = (type: string, x: number, y: number) => act(async () => {
  card()!.dispatchEvent(new PointerEvent(type, { bubbles: true, clientX: x, clientY: y, pointerId: 1 }));
});

describe("Tier card", () => {
  it("shows each tier in its own metal, with the way to the next tier, and Platinum as the top tier", async () => {
    const cases = [
      ["bronze", 1_000_000, "#c98d5a", "฿15,000 to Silver", "Silver ฿25,000"],
      ["silver", 6_680_000, "#b9c0c9", "฿8,200 to Gold", "Gold ฿75,000"],
      ["gold", 7_580_000, "#d3a64a", "฿124,200 to Platinum", "Platinum ฿200,000"],
      ["platinum", 21_000_000, "#b9c6dc", "Top tier", null],
    ] as const;
    for (const [tier, tierSpend, stop, left, right] of cases) {
      state.value = value({ tier, tierSpend });
      await render();
      expect(card()!.dataset.tier).toBe(tier);
      expect(card()!.getAttribute("aria-label")).toBe(`${tier[0].toUpperCase()}${tier.slice(1)} tier card`);
      expect(document.querySelector('[data-testid="tier-card-metal"]')!.getAttribute("style")).toContain(stop);
      expect(card()!.textContent).toContain(left);
      if (right) expect(card()!.textContent).toContain(right);
      // Platinum has no next tier, so no bar.
      expect(document.querySelector('[data-testid="tier-card-progress"]') !== null).toBe(tier !== "platinum");
    }
    // Silver to Gold: ฿41,800 of the ฿50,000 from Silver.
    state.value = value();
    await render();
    expect(document.querySelector<HTMLElement>('[data-testid="tier-card-progress"]')!.style.width).toBe("83.6%");
    expect(card()!.textContent).toContain("Kai Tanaka");
    expect(card()!.textContent).toContain(`Silver since ${staffDate(Date.UTC(2026, 2, 3))} · 9 stays`);
    expect(card()!.textContent).toContain("Baan Talay");
  });

  it("shows no card, and leaves no gap, for a guest with no tier or before the first count", async () => {
    for (const next of [null, value({ tier: "none", tierSpend: 0 }), value({ counted: false })]) {
      state.value = next;
      await render();
      expect(card()).toBeNull();
      expect(document.body.firstElementChild!.innerHTML).toBe("");
    }
  });

  it("holds the card's place while the value loads, so the profile below doesn't jump", async () => {
    await act(async () => root.render(createElement(TierCard, { customerId, name: "Kai Tanaka", className: "col-span-full" })));
    const placeholder = document.querySelector('[data-testid="tier-card-placeholder"]')!;
    expect(placeholder.getAttribute("aria-hidden")).toBe("true");
    // The card's own size and the header's grid placement.
    for (const size of ["aspect-[1.586]", "w-[300px]", "max-w-full", "col-span-full"]) expect(placeholder.classList).toContain(size);
    state.value = value();
    await act(async () => root.render(createElement(TierCard, { customerId, name: "Kai Tanaka", className: "col-span-full" })));
    expect(document.querySelector('[data-testid="tier-card-placeholder"]')).toBeNull();
    expect(document.querySelector('[data-testid="tier-card-area"]')!.classList).toContain("col-span-full");
    expect(card()!.classList).toContain("aspect-[1.586]");
  });

  it("gives each ladder row Reached, Current or the baht to go, exactly at each tier's start and one baht either side", async () => {
    const baht = 100;
    const expected: Record<number, (string | undefined)[][]> = {
      [TIER_FROM.silver - baht]: [["current", "Current"], ["ahead", "฿1 to go"], ["ahead", "฿50,001 to go"], ["ahead", "฿175,001 to go"]],
      [TIER_FROM.silver]: [["reached", "✓ Reached"], ["current", "Current"], ["ahead", "฿50,000 to go"], ["ahead", "฿175,000 to go"]],
      [TIER_FROM.silver + baht]: [["reached", "✓ Reached"], ["current", "Current"], ["ahead", "฿49,999 to go"], ["ahead", "฿174,999 to go"]],
      [TIER_FROM.gold - baht]: [["reached", "✓ Reached"], ["current", "Current"], ["ahead", "฿1 to go"], ["ahead", "฿125,001 to go"]],
      [TIER_FROM.gold]: [["reached", "✓ Reached"], ["reached", "✓ Reached"], ["current", "Current"], ["ahead", "฿125,000 to go"]],
      [TIER_FROM.gold + baht]: [["reached", "✓ Reached"], ["reached", "✓ Reached"], ["current", "Current"], ["ahead", "฿124,999 to go"]],
      [TIER_FROM.platinum - baht]: [["reached", "✓ Reached"], ["reached", "✓ Reached"], ["current", "Current"], ["ahead", "฿1 to go"]],
      [TIER_FROM.platinum]: [["reached", "✓ Reached"], ["reached", "✓ Reached"], ["reached", "✓ Reached"], ["current", "Current"]],
      [TIER_FROM.platinum + baht]: [["reached", "✓ Reached"], ["reached", "✓ Reached"], ["reached", "✓ Reached"], ["current", "Current"]],
    };
    for (const [spend, statuses] of Object.entries(expected)) {
      state.value = value({ tier: tierForSpend(Number(spend)), tierSpend: Number(spend) });
      await render();
      await openLadder();
      expect(rows(), `at ${spend}`).toEqual(statuses);
      await pressEscape();
    }
    // The card agrees one baht below Gold.
    state.value = value({ tier: "silver", tierSpend: TIER_FROM.gold - baht });
    await render();
    expect(card()!.textContent).toContain("฿1 to Gold");
  });

  it("puts the pin at the tier basis, and keeps an earned tier Current when a later void left the basis below it", async () => {
    // Gold earned, then a void or full refund after its 30 days: the tier stays, the basis is lower. (A partial refund doesn't lower the basis.)
    state.value = value({ tier: "gold", tierSpend: 7_000_000 });
    await render();
    await openLadder();
    expect(rows()).toEqual([["reached", "✓ Reached"], ["reached", "✓ Reached"], ["current", "Current"], ["ahead", "฿130,000 to go"]]);
    // Silver ฿25k is a third of the way, Gold ฿75k two thirds: ฿70k is 90% from one to the other.
    expect(document.querySelector<HTMLElement>('[data-testid="tier-ladder-pin"]')!.style.left).toBe(`${((1 + 0.9) / 3) * 100}%`);
    expect(ladder()!.textContent).toContain("Kai Tanaka · ฿70,000 counted toward tiers");
    expect(ladder()!.textContent).toContain("a void or full refund within 30 days of reaching it can");
  });

  it("shows the same amounts with and without finance access, and never says VIP", async () => {
    for (const access of [null, finance]) {
      state.value = value({ tier: "gold", tierSpend: 8_640_000, finance: access });
      await render();
      expect(card()!.textContent).toContain("฿113,600 to Platinum");
      await openLadder();
      expect(rows().at(-1)).toEqual(["ahead", "฿113,600 to go"]);
      expect(ladder()!.textContent).toContain("฿86,400 counted toward tiers");
      expect(document.body.innerHTML).not.toMatch(/vip/i);
      await pressEscape();
    }
  });

  it("names an incomplete count in the ladder", async () => {
    state.value = value({ partial: true, otherCurrency: true });
    await render();
    await openLadder();
    expect(ladder()!.textContent).toContain("Counts the latest 100 receipts, stays and visits only.");
    expect(ladder()!.textContent).toContain("Money in other currencies isn't counted.");
  });
});

describe("Tier card ladder sheet", () => {
  it("opens from ⓘ, closes with Escape or ✕, and puts focus back on ⓘ each time", async () => {
    state.value = value();
    await render();
    expect(infoButton().getAttribute("aria-haspopup")).toBe("dialog");
    await openLadder();
    expect(ladder()!.querySelector("h2")?.textContent).toBe("Tier ladder");
    expect(ladder()!.contains(document.activeElement)).toBe(true);
    await pressEscape();
    expect(ladder()).toBeNull();
    expect(document.activeElement).toBe(infoButton());

    await openLadder();
    const close = [...ladder()!.querySelectorAll("button")].find((button) => button.textContent === "Close")!;
    await act(async () => close.click());
    await act(async () => { await new Promise((done) => setTimeout(done, 20)); });
    expect(ladder()).toBeNull();
    expect(document.activeElement).toBe(infoButton());
  });

  it("reaches ⓘ by keyboard: it is a real button inside the card", async () => {
    state.value = value();
    await render();
    expect(card()!.contains(infoButton())).toBe(true);
    expect(infoButton().type).toBe("button");
    infoButton().focus();
    expect(document.activeElement).toBe(infoButton());
  });
});

describe("Tier card motion", () => {
  it("flips once after a recent promotion, and not again on reload", async () => {
    const tierAt = Date.now() - 2 * HOUR;
    state.value = value({ tier: "gold", tierSpend: 7_580_000, tierAt });
    await render();
    expect(flips()).toHaveLength(1);
    await act(async () => { await Promise.resolve(); });
    // Then one shine and the sparks, each once.
    expect(animate.mock.calls.length).toBeGreaterThan(1);
    expect(animate.mock.calls.every(([, options]) => (options as KeyframeAnimationOptions).iterations === undefined)).toBe(true);
    expect(localStorage.getItem("admin:customers:tier-card:cust_1")).toBe(String(tierAt));

    await act(async () => root.unmount());
    root = createRoot(document.body.appendChild(document.createElement("div")));
    animate.mockClear();
    await render();
    expect(card()!.dataset.tier).toBe("gold");
    expect(flips()).toHaveLength(0);
  });

  it("doesn't flip for a promotion older than a week, or with no promotion time", async () => {
    for (const tierAt of [Date.now() - 8 * 24 * HOUR, null]) {
      state.value = value({ tier: "gold", tierSpend: 7_580_000, tierAt });
      await render();
      expect(flips()).toHaveLength(0);
    }
  });

  it("flips again when the guest moves back up after a demotion it has shown", async () => {
    const show = async (tier: string, tierAt: number) => {
      animate.mockClear();
      state.value = value({ tier, tierSpend: 7_580_000, tierAt });
      await render();
      await act(async () => { await Promise.resolve(); });
      return flips().length;
    };
    expect(await show("gold", Date.now() - 2 * 24 * HOUR)).toBe(1);
    // A void took Gold back within its 30 days: Silver, with Silver's own (older) promotion time.
    expect(await show("silver", Date.now() - 60 * 24 * HOUR)).toBe(0);
    expect(await show("gold", Date.now() - HOUR)).toBe(1);
  });

  it("with reduced motion shows the new tier at once: no flip, no sparks, no tilt", async () => {
    reducedMotion(true);
    state.value = value({ tier: "gold", tierSpend: 7_580_000, tierAt: Date.now() - HOUR });
    await render();
    expect(card()!.dataset.tier).toBe("gold");
    expect(animate).not.toHaveBeenCalled();
    stubBox();
    await point("pointermove", 250, 20);
    expect(card()!.hasAttribute("data-tilt")).toBe(false);
    expect(card()!.style.getPropertyValue("--ry")).toBe("");
    // Opening the ladder shows the pin where it ends.
    await openLadder();
    expect(animate).not.toHaveBeenCalled();
  });

  it("tilts toward the pointer and settles when it leaves", async () => {
    state.value = value();
    await render();
    stubBox();
    await point("pointermove", 300, 0);
    expect(card()!.hasAttribute("data-tilt")).toBe(true);
    expect(card()!.style.getPropertyValue("--ry")).toBe("11.00deg");
    expect(card()!.style.getPropertyValue("--rx")).toBe("8.00deg");
    // React reports leaving from pointerout toward an element outside the card.
    await act(async () => { card()!.dispatchEvent(new PointerEvent("pointerout", { bubbles: true, relatedTarget: document.body })); });
    expect(card()!.hasAttribute("data-tilt")).toBe(false);
    expect(card()!.style.getPropertyValue("--ry")).toBe("0deg");
  });

  it("ignores pointer moves inside the open ladder: the sheet is a React child of the card but sits elsewhere", async () => {
    state.value = value();
    await render();
    stubBox();
    await openLadder();
    await act(async () => { ladder()!.querySelector("p")!.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, clientX: 600, clientY: 900, pointerId: 1 })); });
    expect(tilted()).toBe(false);
    expect(["", "0deg"]).toContain(angle("--ry"));
    await pressEscape();
    expect(tilted()).toBe(false);
  });

  it("settles the card as the ladder opens, since it gets no pointer leave from there", async () => {
    state.value = value();
    await render();
    stubBox();
    await point("pointermove", 300, 0);
    expect(tilted()).toBe(true);
    await openLadder();
    expect(tilted()).toBe(false);
    expect([angle("--rx"), angle("--ry")]).toEqual(["0deg", "0deg"]);
    await pressEscape();
    expect(tilted()).toBe(false);
  });

  it("measures the wrapper, which doesn't rotate, and leaves vertical scrolling and pinch-zoom to the page", async () => {
    state.value = value();
    await render();
    const area = document.querySelector<HTMLElement>('[data-testid="tier-card-area"]')!;
    // The card itself measures 0 × 0 here: only the wrapper's box can tilt it.
    area.getBoundingClientRect = () => ({ left: 0, top: 0, width: 300, height: 189, right: 300, bottom: 189, x: 0, y: 0, toJSON: () => ({}) });
    await point("pointermove", 300, 0);
    expect([angle("--rx"), angle("--ry")]).toEqual(["8.00deg", "11.00deg"]);
    expect(area.style.getPropertyValue("--ry")).toBe("");
    expect([...area.classList]).toEqual(expect.arrayContaining(["touch-pan-y", "touch-pinch-zoom"]));
  });

  it("keeps the tilt in range when a drag carries on past the card's edge", async () => {
    state.value = value();
    await render();
    stubBox();
    await point("pointermove", 450, -100);
    expect([angle("--rx"), angle("--ry")]).toEqual(["8.00deg", "11.00deg"]);
    await point("pointermove", -200, 400);
    expect([angle("--rx"), angle("--ry")]).toEqual(["-8.00deg", "-11.00deg"]);
  });

  it("doesn't celebrate a demotion: back to Gold after a void, keeping Platinum's promotion time or with Gold's own", async () => {
    const platinumAt = Date.now() - HOUR, goldAt = Date.now() - 3 * 24 * HOUR;
    state.value = value({ tier: "platinum", tierSpend: 20_000_000, tierAt: platinumAt });
    await render();
    expect(flips()).toHaveLength(1);
    await act(async () => { await Promise.resolve(); });
    for (const tierAt of [platinumAt, goldAt]) {
      animate.mockClear();
      state.value = value({ tier: "gold", tierSpend: 7_600_000, tierAt });
      await render();
      expect(card()!.dataset.tier).toBe("gold");
      expect(flips(), `Gold at ${tierAt === platinumAt ? "Platinum's" : "its own"} time`).toHaveLength(0);
    }
    // One remembered promotion time per guest, however many tiers it has shown.
    expect(Object.keys(localStorage)).toEqual(["admin:customers:tier-card:cust_1"]);
  });

  const showAgain = async (tier: string, tierAt: number | null) => {
    animate.mockClear();
    state.value = value({ tier, tierSpend: 7_580_000, tierAt });
    await render();
    await act(async () => { await Promise.resolve(); });
    return flips().length;
  };

  it("celebrates a newer promotion time even to the same tier, after a demotion this browser never saw", async () => {
    expect(await showAgain("gold", Date.now() - 6 * 24 * HOUR)).toBe(1);
    // Overnight a void took Gold back (unseen here); today the guest earned Gold again.
    expect(await showAgain("gold", Date.now() - HOUR)).toBe(1);
  });

  it("never celebrates an older promotion time, even with a higher tier (a merge keeps the guest's own time)", async () => {
    expect(await showAgain("silver", Date.now() - HOUR)).toBe(1);
    expect(await showAgain("gold", Date.now() - 2 * 24 * HOUR)).toBe(0);
  });

  it("celebrates a guest's first tier: the first count is reaching a tier", async () => {
    expect(await showAgain("bronze", Date.now() - 60_000)).toBe(1);
  });

  it("never flips when storage can't be read, so a blocked browser can't replay it on every view", async () => {
    const blocked = () => { throw new DOMException("blocked", "SecurityError"); };
    vi.stubGlobal("localStorage", { getItem: blocked, setItem: blocked, removeItem: blocked });
    expect(await showAgain("gold", Date.now() - HOUR)).toBe(0);
  });

  it("keeps nothing once the promotion is older than a week", async () => {
    const stored = () => localStorage.getItem("admin:customers:tier-card:cust_1");
    expect(await showAgain("gold", Date.now() - HOUR)).toBe(1);
    expect(stored()).not.toBeNull();
    expect(await showAgain("gold", Date.now() - 8 * 24 * HOUR)).toBe(0);
    expect(stored()).toBeNull();
    expect(await showAgain("gold", null)).toBe(0);
    expect(Object.keys(localStorage)).toEqual([]);
  });
});
