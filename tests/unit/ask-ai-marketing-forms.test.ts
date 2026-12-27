// @vitest-environment happy-dom
import { act, createElement, type ComponentProps, type ComponentType } from "react";
import { createRoot, type Root } from "react-dom/client";
import { getFunctionName, type FunctionReference } from "convex/server";
import { api } from "convex/_generated/api";
import { IntlProvider } from "use-intl";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AskAiChange } from "@/components/admin/ask-ai/ask-ai-types";
import { ChangeCard } from "@/components/admin/ask-ai/ChangeCard";
import { ChangeCouponForm } from "@/components/admin/ask-ai/forms/ChangeCouponForm";
import { CreateCouponForm } from "@/components/admin/ask-ai/forms/CreateCouponForm";
import { RecordAdSpendForm } from "@/components/admin/ask-ai/forms/RecordAdSpendForm";
import { TASK_FORMS, type TaskFormProps } from "@/components/admin/ask-ai/forms/task-forms";
import { TrackingLinkForm } from "@/components/admin/ask-ai/forms/TrackingLinkForm";
import { formatCardValue } from "@/lib/ask-ai/card-format";
import { TASKS } from "../../convex/concierge/staffTasks/registry";
import en from "../../messages/commerce/en.json";
import th from "../../messages/commerce/th.json";

/* Ask AI marketing tasks · the four Tasks-menu forms report the request the server expects; the card words their values and Undo. */

// 2026-12-20 10:00 in Bangkok.
const NOW = Date.UTC(2026, 11, 20, 3, 0);
let root: Root;

const coupon = (id: string, code: string, status: string, rules: Record<string, unknown>) => ({
  _id: id, code, status, used: 0, discountGranted: 0, system: false, currentVersion: 1, createdAt: 1, updatedAt: 1,
  rules: { benefit: { kind: "percent", percent: 1500 }, scope: "accommodation", ...rules },
});
const data = vi.hoisted(() => ({ campaigns: [] as unknown[], coupons: [] as unknown[], villas: [] as unknown[] }));
vi.mock("convex/react", () => ({
  useQuery: (ref: FunctionReference<"query">, args: unknown) => {
    if (args === "skip") return undefined;
    const name = getFunctionName(ref);
    if (name === getFunctionName(api.marketing.queries.listCampaignOptions)) return data.campaigns;
    if (name === getFunctionName(api.marketing.queries.catalog)) return data.villas;
    if (name === getFunctionName(api.marketing.queries.listCoupons)) {
      const status = (args as { status?: string }).status;
      return (data.coupons as { status: string }[]).filter((row) => !status || row.status === status);
    }
    return undefined;
  },
}));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  data.campaigns = [{ _id: "c-songkran", name: "Songkran 2027", status: "active" }, { _id: "c-old", name: "Loy Krathong 2025", status: "archived" }];
  data.coupons = [
    coupon("k-songkran", "SONGKRAN15", "active", { bookTo: "2027-04-15" }),
    coupon("k-loy", "LOYKRATHONG", "active", { bookTo: "2026-12-31", stayTo: "2026-12-01" }),
    coupon("k-spa", "SPA500", "paused", { benefit: { kind: "fixed", amount: 50000 }, scope: "services" }),
    coupon("k-gone", "OLD10", "archived", {}),
  ];
  data.villas = [{ _id: "v1", name: "Mossbell Pool Villa", slug: "mossbell", status: "active" }, { _id: "v2", name: "Teak House", slug: "teak-house", status: "draft" }];
  root = createRoot(document.body.appendChild(document.createElement("div")));
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = "";
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function render(node: ReturnType<typeof createElement>, messages: unknown = en, locale = "en") {
  const config = { locale, timeZone: "Asia/Bangkok", messages } as Omit<ComponentProps<typeof IntlProvider>, "children">;
  return act(async () => root.render(createElement(IntlProvider, config as ComponentProps<typeof IntlProvider>, node)));
}
/** Renders a form and returns the last request it reported. */
async function form(Form: ComponentType<TaskFormProps>, initial: unknown = null) {
  const onChange = vi.fn();
  await render(createElement(Form, { initial, onChange }));
  return () => onChange.mock.calls.at(-1)?.[0] as unknown;
}
const text = () => document.body.textContent ?? "";
const input = (selector: string) => document.querySelector<HTMLInputElement>(selector)!;
const byLabel = (label: string) => {
  const found = [...document.querySelectorAll("label")].find((el) => el.textContent?.trim() === label);
  return document.getElementById(found!.htmlFor) as HTMLInputElement;
};
const type = (el: HTMLInputElement, value: string) => act(async () => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(el, value);
  el.dispatchEvent(new Event("input", { bubbles: true }));
});
const pick = (value: string) => act(async () => { input(`input[type="radio"][value="${value}"]`).click(); });
const press = (name: string) => act(async () => { [...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === name)!.click(); });

describe("Tasks menu forms", () => {
  it("has a form, an icon and words for every job of the server, and none for a job that is gone", () => {
    const kinds = TASKS.map((task) => task.kind).sort();
    expect(Object.keys(TASK_FORMS).sort()).toEqual(kinds);
    expect(Object.keys(en.Commerce.assistant.taskInfo).filter((kind) => kind !== "unknown").sort()).toEqual(kinds);
  });

  it("create coupon: upper-cases the code, takes a preset or a typed amount, and says when % reads as baht", async () => {
    const last = await form(CreateCouponForm);
    expect(last()).toBeNull();
    await type(byLabel("Coupon code"), "songkran15");
    await type(byLabel("Discount"), "15");
    expect(last()).toEqual({ code: "SONGKRAN15", discount: 15, unit: "percent", applies_to: "stays" });
    await press("฿500");
    await pick("both");
    expect(last()).toEqual({ code: "SONGKRAN15", discount: 500, unit: "baht", applies_to: "both" });
    await pick("percent");
    expect(text()).toContain("Over 100 with % reads as ฿500, as in the coupon builder.");
    await type(byLabel("Last booking day (optional)"), "2027-04-15");
    expect(last()).toMatchObject({ unit: "percent", last_booking_day: "2027-04-15" });
    // A past day, or a code the builder refuses, reports nothing.
    await type(byLabel("Last booking day (optional)"), "2026-12-19");
    expect(last()).toBeNull();
    await type(byLabel("Last booking day (optional)"), "");
    await type(byLabel("Coupon code"), "ab");
    expect(last()).toBeNull();
  });

  it("create coupon: Edit opens the card's own request", async () => {
    const last = await form(CreateCouponForm, { code: "SPA500", discount: 500, unit: "baht", applies_to: "spa", campaign_id: "c-songkran" });
    expect(last()).toEqual({ code: "SPA500", discount: 500, unit: "baht", applies_to: "spa", campaign_id: "c-songkran" });
    expect(text()).toContain("Songkran 2027");
  });

  it("change coupon: finds a coupon, offers only its changes, and keeps Extend off once its stay dates ended", async () => {
    const last = await form(ChangeCouponForm);
    // Archived coupons are not offered.
    expect(text()).not.toContain("OLD10");
    await type(byLabel("Find a coupon"), "song");
    expect(text()).not.toContain("SPA500");
    await pick("k-songkran");
    expect([...document.querySelectorAll('input[name$="-action"]')].map((el) => (el as HTMLInputElement).value)).toEqual(["pause", "extend7", "extend30", "end_today"]);
    await pick("extend30");
    expect(last()).toEqual({ coupon_id: "k-songkran", action: "extend", extend_days: 30 });
    await pick("pause");
    expect(last()).toEqual({ coupon_id: "k-songkran", action: "pause" });
    await type(byLabel("Find a coupon"), "");
    await pick("k-loy");
    expect(last()).toBeNull();
    expect(input('input[value="extend7"]').disabled).toBe(true);
    expect(text()).toContain("Its stay dates ended, so Extend is off.");
    await pick("k-spa");
    expect([...document.querySelectorAll('input[name$="-action"]')].map((el) => (el as HTMLInputElement).value)).toEqual(["resume", "end_today"]);
    expect(text()).toContain("฿500 · last booking day No end");
  });

  it("record ad spend: a date chip or two dates, and the days it covers", async () => {
    const last = await form(RecordAdSpendForm, { campaign_id: "c-songkran" });
    await type(byLabel("Amount (฿)"), "4,250.50");
    expect(last()).toEqual({ campaign_id: "c-songkran", amount_baht: 4250.5, range: "last7" });
    expect(text()).toContain("13 Dec 2026 – 19 Dec 2026");
    await pick("lastWeek");
    expect(text()).toContain("7 Dec 2026 – 13 Dec 2026");
    await pick("custom");
    expect(last()).toBeNull();
    await type(byLabel("From"), "2026-12-01");
    await type(byLabel("To"), "2026-12-07");
    await type(byLabel("Note (optional)"), " Meta ads ");
    expect(last()).toEqual({ campaign_id: "c-songkran", amount_baht: 4250.5, range: "custom", from: "2026-12-01", to: "2026-12-07", note: "Meta ads" });
    await type(byLabel("Amount (฿)"), "12.345");
    expect(last()).toBeNull();
  });

  it("tracking link: shows the short link its name makes, and marks a villa not on the website", async () => {
    const last = await form(TrackingLinkForm, { campaign_id: "c-songkran" });
    await type(byLabel("Link name"), "Instagram bio · Songkran");
    expect(text()).toContain("Short link: /instagram-bio-songkran (the card shows the final one)");
    expect(last()).toEqual({ name: "Instagram bio · Songkran", campaign_id: "c-songkran", opens: "booking" });
    await pick("villa");
    // A villa page needs its villa first.
    expect(last()).toBeNull();
    await pick("spa");
    expect(last()).toEqual({ name: "Instagram bio · Songkran", campaign_id: "c-songkran", opens: "spa" });
  });

  it("tracking link: Edit opens a hidden villa's link with the draft note", async () => {
    const last = await form(TrackingLinkForm, { name: "Teak House launch", campaign_id: "c-songkran", opens: "villa", villa_slug: "teak-house", coupon_id: "k-songkran" });
    expect(last()).toEqual({ name: "Teak House launch", campaign_id: "c-songkran", opens: "villa", villa_slug: "teak-house", coupon_id: "k-songkran" });
    expect(text()).toContain("This villa isn’t on the website yet, so the link is saved as a draft.");
  });
});

describe("marketing cards", () => {
  const change = (over: Partial<AskAiChange>): AskAiChange => ({
    id: "c1", kind: "create_coupon", op: "create", impact: "normal", status: "pending",
    rows: [
      { label: "couponCode", value: { type: "text", text: "SONGKRAN15" } },
      { label: "discount", value: { type: "percent", basisPoints: 1250 } },
      { label: "appliesTo", value: { type: "choice", choice: "stays" } },
      { label: "couponStatus", value: { type: "choice", choice: "active" } },
    ],
    result: null, progress: null, progressAt: null, claimedAt: null,
    createdAt: NOW - 60_000, expiresAt: NOW + 9 * 60_000, resolvedAt: null, requesterName: "Narin", mine: true, source: "menu",
    undoOf: null, undoneBy: null, undoChain: { role: null, latest: null, inPlace: true }, undo: { kind: "reverse" }, undoable: false, undoRefusal: null,
    cancelReason: null, refusal: null, typed: null, args: null,
    ...over,
  });
  const card = (value: AskAiChange, messages: unknown = en, locale = "en") =>
    render(createElement(ChangeCard, { change: value, now: NOW, onConfirm: async () => {}, onCancel: async () => {} }), messages, locale);

  it("words percent and choice values, and a choice a newer server adds reads as its key", () => {
    const format = { locale: "en", t: (key: string) => key, has: (key: string) => key === "values.choice.paused" };
    expect(formatCardValue({ type: "percent", basisPoints: 1250 }, format)).toBe("12.5%");
    expect(formatCardValue({ type: "choice", choice: "paused" }, format)).toBe("values.choice.paused");
    expect(formatCardValue({ type: "choice", choice: "brandNew" }, format)).toBe("brandNew");
  });

  it("shows the rows, the task and what its Undo does, in English and Thai", async () => {
    await card(change({}));
    expect(text()).toContain("Create a coupon");
    expect(text()).toContain("Coupon codeSONGKRAN15");
    expect(text()).toContain("Discount12.5%");
    expect(text()).toContain("Applies toVilla stays");
    expect(text()).toContain("Coupon statusLive");
    expect(text()).toContain("Undo archives it (its code stays reserved), or pauses it if already used");
    await card(change({}), th, "th");
    expect(text()).toContain("สร้างคูปอง");
    expect(text()).toContain("ใช้งานอยู่");
    expect(text()).toContain("ย้อนกลับจะเก็บถาวร (โค้ดนี้ยังถูกจองไว้)");
  });

  it("says a campaign's status when it isn't live", async () => {
    await card(change({ rows: [{ label: "campaign", value: { type: "text", text: "Loy Krathong 2026" } }, { label: "campaignStatus", value: { type: "choice", choice: "ended" } }] }));
    expect(text()).toContain("Campaign statusEnded");
  });

  it("a tracking link says its 10 minutes, and once they pass says so instead of the 30-day window", async () => {
    const link = change({ kind: "make_tracking_link", rows: [{ label: "shortLink", value: { type: "text", text: "/instagram-bio-songkran" } }] });
    await card(link);
    expect(text()).toContain("Undo available for 10 min, until someone opens the link");
    await card({ ...link, status: "confirmed", resolvedAt: NOW - 11 * 60_000, undoRefusal: { reasonKey: "window_closed" } });
    expect(text()).toContain("The time to undo this has passed.");
    expect(text()).not.toContain("30-day");
  });

  it("a done tracking link card copies the live link's full address; a waiting or draft one has nothing to copy", async () => {
    const writeText = vi.fn(async () => {});
    vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
    const rows = (status: string) => [{ label: "shortLink", value: { type: "text" as const, text: "/instagram-bio-songkran" } }, { label: "linkStatus", value: { type: "choice" as const, choice: status } }];
    const link = change({ kind: "make_tracking_link", rows: rows("active") });
    const copy = () => document.querySelector<HTMLButtonElement>('button[aria-label="Copy /instagram-bio-songkran"]');
    await card(link);
    expect(copy()).toBeNull();
    await card({ ...link, status: "confirmed", resolvedAt: NOW - 60_000, undoable: true, result: rows("active") });
    await act(async () => copy()!.click());
    expect(writeText).toHaveBeenCalledWith(`${window.location.origin}/instagram-bio-songkran`);
    expect(text()).toContain("Link copied");
    await card({ ...link, status: "confirmed", resolvedAt: NOW - 60_000, undoable: true, result: rows("draft") });
    expect(copy()).toBeNull();
    // Thai words for the button and what a screen reader hears.
    await card({ ...link, status: "confirmed", resolvedAt: NOW - 60_000, undoable: true, result: rows("active") }, th, "th");
    expect(document.querySelector('button[aria-label="คัดลอก /instagram-bio-songkran"]')).not.toBeNull();
  });
});
