// @vitest-environment happy-dom
import { act, createElement, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ConditionLine } from "@/components/admin/staff-pay/ConditionLine";
import { StaffLevelCard } from "@/components/admin/staff-pay/StaffLevelCard";
import type { ConditionView, LevelView } from "@/components/admin/staff-pay/types";
import { metricText } from "@/lib/staff-pay/format";

const LEVELS: LevelView[] = [
  { id: "trainee", name: "Trainee", metal: "bronze" },
  { id: "therapist", name: "Therapist", metal: "silver" },
  { id: "senior", name: "Senior", metal: "gold" },
  { id: "master", name: "Master", metal: "platinum" },
];
const CONDITIONS: ConditionView[] = [
  { id: "sales", label: "Service sales", op: "gte", target: 6_000_000, now: 6_840_000, unit: "money", info: "Paid treatments she performed." },
  { id: "rebook", label: "Rebook rate", op: "gte", target: 4_000, now: 3_700, unit: "percent" },
  { id: "late", label: "Late cancels", op: "lte", target: 1, now: 0, unit: "count" },
];
type CardProps = ComponentProps<typeof StaffLevelCard>;
const props = (extra: Partial<CardProps> = {}): CardProps => ({
  business: "Auralis Cove Retreat", staffId: "staff-01", name: "Kanya Srisuk", level: LEVELS[1], since: "1 Jun 2025",
  next: { name: "Senior", monthsMet: 2, monthsNeeded: 3 },
  ladder: { levels: LEVELS, heldIndex: 1, conditions: CONDITIONS, months: 3 },
  ...extra,
});

let root: Root;
let animate: ReturnType<typeof vi.fn>;
const originalAnimate = HTMLElement.prototype.animate;
const reducedMotion = (matches: boolean) => vi.spyOn(window, "matchMedia").mockImplementation((query: string) => ({ matches, media: query } as MediaQueryList));

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.clear();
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

const render = (extra: Partial<CardProps> = {}) => act(async () => root.render(createElement(StaffLevelCard, props(extra))));
const card = () => document.querySelector<HTMLElement>('[data-testid="staff-level-card"]')!;
const ladder = () => document.querySelector<HTMLElement>('[role="dialog"]');
const flips = () => animate.mock.calls.filter(([keyframes]) => JSON.stringify(keyframes).includes("rotateY"));
const sweeps = () => animate.mock.calls.filter(([keyframes]) => JSON.stringify(keyframes).includes("translateX(100%)"));
const sparks = () => animate.mock.calls.filter(([keyframes]) => JSON.stringify(keyframes).includes("scale(0.3)"));

describe("Staff level card", () => {
  it("shows the level in its metal, since when, and the months met toward the next level", async () => {
    await render();
    expect(card().getAttribute("role")).toBe("group");
    expect(card().getAttribute("aria-label")).toBe("Kanya Srisuk · Therapist level");
    expect(card().querySelector<HTMLElement>("[style*='background']")!.getAttribute("style")).toContain("#b9c0c9");
    for (const text of ["Auralis Cove Retreat", "Kanya Srisuk", "Therapist since 1 Jun 2025", "2 of 3 months met", "Next: Senior"]) expect(card().textContent).toContain(text);
    const months = [...document.querySelectorAll<HTMLElement>('[data-testid="staff-level-months"] > span')].map((span) => span.dataset.month);
    expect(months).toEqual(["met", "met", "now"]);
    expect(card().textContent).not.toContain("Top level");
  });

  it("says Top level, with no months bar, when there is no next level", async () => {
    await render({ level: LEVELS[3], next: undefined, ladder: { levels: LEVELS, heldIndex: 3, conditions: [], months: 3 } });
    expect(card().getAttribute("aria-label")).toBe("Kanya Srisuk · Master level");
    expect(card().textContent).toContain("Top level");
    expect(card().textContent).not.toContain("months met");
    expect(document.querySelector('[data-testid="staff-level-months"]')).toBeNull();
  });

  it("opens the level ladder from ⓘ: Reached, Current and Next, then what the next level takes", async () => {
    await render({ ladder: { levels: LEVELS, heldIndex: 1, conditions: CONDITIONS, months: 3, note: "Rebook counts guests seen again within 60 days." } });
    const info = document.querySelector<HTMLButtonElement>('button[aria-label="Level ladder for Kanya Srisuk"]')!;
    expect(info.type).toBe("button");
    expect(ladder()).toBeNull();
    await act(async () => info.click());
    expect(ladder()!.textContent).toContain("Level ladder");
    expect(ladder()!.textContent).toContain("Kanya Srisuk · Therapist");
    const rows = [...ladder()!.querySelectorAll<HTMLLIElement>('ul[aria-label="Levels"] li')].map((li) => [li.textContent, li.dataset.status]);
    // Each row: the medal's initial, the level, then where the person stands.
    expect(rows).toEqual([["TTrainee✓ Reached", "reached"], ["TTherapistCurrent", "current"], ["SSeniorNext", "next"], ["MMaster", "ahead"]]);
    expect([...ladder()!.querySelectorAll<HTMLElement>('ul[aria-label="Levels"] [data-on]')].map((medal) => medal.dataset.on)).toEqual(["true", "true", "false", "false"]);
    expect(ladder()!.textContent).toContain("To reach Senior, every month for 3 months running");
    expect(ladder()!.querySelectorAll('ul[aria-label="What Senior takes"] li')).toHaveLength(3);
    expect(ladder()!.textContent).toContain("Rebook counts guests seen again within 60 days.");
    // Never pay.
    expect(ladder()!.textContent).not.toMatch(/salary of|฿\d+ a month/i);
  });

  it("flips once each time celebrateKey changes to a new truthy value, then shines and sparks", async () => {
    await render();
    await render({ since: "2 Jun 2025" });
    expect(flips()).toHaveLength(0);
    await render({ celebrateKey: 1 });
    expect(flips()).toHaveLength(1);
    expect(sweeps()).toHaveLength(1);
    expect(sparks()).toHaveLength(16);
    await render({ celebrateKey: 1, since: "1 Jan 2027" });
    expect(flips()).toHaveLength(1);
    await render({ celebrateKey: 2 });
    expect(flips()).toHaveLength(2);
    await render({ celebrateKey: 0 });
    expect(flips()).toHaveLength(2);
  });

  it("celebrates each level-up once per device: not again on the next visit, nor for an older key", async () => {
    await render({ celebrateKey: 5 });
    expect(flips()).toHaveLength(1);
    // The next visit to the page, with the same level-up.
    await act(async () => root.unmount());
    root = createRoot(document.body.appendChild(document.createElement("div")));
    await render({ celebrateKey: 5 });
    await render({ celebrateKey: 4 });
    expect(flips()).toHaveLength(1);
    expect(localStorage.key(0)).toBe("staff-pay:level-card:staff-01");
    await render({ name: "New name", celebrateKey: 5 });
    expect(flips()).toHaveLength(1);
    // A second person with the same display name is independent.
    await render({ staffId: "staff-02", celebrateKey: 5 });
    expect(flips()).toHaveLength(2);
  });

  it("never flips while storage can't be read", async () => {
    const blocked = () => { throw new DOMException("blocked", "SecurityError"); };
    vi.stubGlobal("localStorage", { getItem: blocked, setItem: blocked, removeItem: blocked });
    await render({ celebrateKey: 1 });
    expect(flips()).toHaveLength(0);
  });

  it("never moves under reduced motion, and counts the level-up as seen", async () => {
    reducedMotion(true);
    await render({ celebrateKey: 1 });
    await render({ celebrateKey: 2 });
    expect(animate).not.toHaveBeenCalled();
    expect(card().textContent).toContain("Kanya Srisuk");
    reducedMotion(false);
    await act(async () => root.unmount());
    root = createRoot(document.body.appendChild(document.createElement("div")));
    await render({ celebrateKey: 2 });
    expect(flips()).toHaveLength(0);
  });
});

describe("Condition line", () => {
  const line = async (condition: ConditionView) => {
    await act(async () => root.render(createElement("ul", null, createElement(ConditionLine, { condition }))));
    return document.querySelector<HTMLLIElement>("li")!;
  };

  it("shows money, percent and count against the target, with ✓ only when met", async () => {
    const cases: [ConditionView, string, boolean][] = [
      [CONDITIONS[0], "Service salesMet: ฿68,400 / ≥ ฿60,000", true],
      [{ ...CONDITIONS[0], now: 5_400_050 }, "Service salesNot met yet: ฿54,000 / ≥ ฿60,000", false],
      // A goal not yet met never reads as exactly met: at-least values round down, at-most values up.
      [{ ...CONDITIONS[0], now: 5_999_960 }, "Service salesNot met yet: ฿59,999 / ≥ ฿60,000", false],
      [{ ...CONDITIONS[1], now: 3_999 }, "Rebook rateNot met yet: 39.9% / ≥ 40%", false],
      [{ ...CONDITIONS[0], label: "Discounts given", op: "lte", now: 6_000_010 }, "Discounts givenNot met yet: ฿60,001 / ≤ ฿60,000", false],
      [CONDITIONS[1], "Rebook rateNot met yet: 37% / ≥ 40%", false],
      [{ ...CONDITIONS[1], now: 4_250 }, "Rebook rateMet: 42.5% / ≥ 40%", true],
      [CONDITIONS[2], "Late cancelsMet: 0 / ≤ 1", true],
      [{ ...CONDITIONS[2], now: 2 }, "Late cancelsNot met yet: 2 / ≤ 1", false],
    ];
    for (const [condition, text, met] of cases) {
      const li = await line(condition);
      expect(li.textContent).toBe(text);
      expect(li.dataset.met).toBe(String(met));
      expect(li.querySelector("svg.lucide-check") !== null).toBe(met);
    }
  });

  it("fills the bar to the share of the target, and names the ⓘ after the metric", async () => {
    const bar = async (condition: ConditionView) => (await line(condition)).querySelector<HTMLElement>("[aria-hidden] > span")!.style.width;
    expect(await bar(CONDITIONS[1])).toBe("92.5%");
    expect(await bar(CONDITIONS[0])).toBe("100%");
    expect(await bar({ ...CONDITIONS[2], now: 4 })).toBe("25%");
    await line(CONDITIONS[0]);
    expect(document.querySelector('button[aria-label="About Service sales"]')).not.toBeNull();
  });

  it("formats each unit the way staff read it", () => {
    expect(metricText("money", 6_840_049)).toBe("฿68,400");
    expect(metricText("percent", 3_700)).toBe("37%");
    expect(metricText("percent", 3_333)).toBe("33.3%");
    expect(metricText("count", 12)).toBe("12");
    expect(metricText("money", 5_999_960, "down")).toBe("฿59,999");
    expect(metricText("money", 6_000_010, "up")).toBe("฿60,001");
    expect(metricText("percent", 3_999, "down")).toBe("39.9%");
  });
});
