// @vitest-environment happy-dom
import { act } from "../support/checkout-act";
import { createElement as h, useState, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Button } from "@/components/ui/button";
import { HoldButton, PLAIN_CONFIRM, PLAIN_CONFIRM_TONE, type HoldButtonCopy } from "@/components/ui/hold-button";
import { ContactSheet, type ContactFrame } from "@/components/ui/contact-sheet";
import { MetricChart, TH_COPY, type MetricPoint } from "@/components/ui/metric-chart";
import { NotificationStack, type StackItem } from "@/components/ui/notification-stack";
import { ProgressPlan, type ProgressStep } from "@/components/ui/progress-plan";
import { StackPanel, type StackPage } from "@/components/ui/stack-panel";
import { TransferSteps, type TransferStep } from "@/components/ui/transfer-steps";
import { formatDate } from "@/shared/format/dates";
import { formatMoney } from "@/shared/format/money";
import { QrCode } from "@/components/ui/qr-code";
import { StatStrip } from "@/components/ui/stat";
import { buildQrMatrix } from "@/lib/qr-matrix";

/* Shared affiliate UI primitives composed by guest, portal and owner screens. */

let root: Root;
const render = (element: ReactElement) => act(async () => root.render(element));
const $ = <T extends Element = HTMLElement>(selector: string) => document.querySelector<T>(selector);
const $$ = <T extends Element = HTMLElement>(selector: string) => [...document.querySelectorAll<T>(selector)];
const buttonNamed = (name: string) => $$<HTMLButtonElement>("button").find((b) => (b.getAttribute("aria-label") ?? b.textContent?.trim()) === name);
const click = (el: Element | null | undefined) => act(async () => { expect(el).toBeTruthy(); (el as HTMLElement).click(); });
const pointer = (el: Element, type: string, clientX: number, clientY = 0) =>
  act(async () => { el.dispatchEvent(new PointerEvent(type, { bubbles: true, button: 0, pointerId: 7, pointerType: "touch", clientX, clientY })); });
const tick = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const key = (el: Element | null | undefined, k: string) =>
  act(async () => { el!.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true })); });
const classes = (el: Element | null) => new Set((el?.getAttribute("class") ?? "").split(/\s+/).filter(Boolean));

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  root = createRoot(document.body.appendChild(document.createElement("div")));
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = "";
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("StatStrip", () => {
  it("renders every item as a term and its value, with ⓘ only where there is an explanation", async () => {
    await render(h(StatStrip, { items: [
      { label: "Clicks", value: "1,240", hint: "January", info: "Opened one of your links." },
      { label: "Bookings", value: "18" },
      { label: "Earned", value: "฿4,200", hint: "Paid 5 Feb", info: "After the stay.", infoLabel: "How earnings work" },
    ] }));
    const dl = $("dl")!;
    expect(dl).toBeTruthy();
    expect($$("dt").map((dt) => dt.textContent)).toEqual(["Clicks", "Bookings", "Earned"]);
    expect($$("dd").map((dd) => dd.textContent)).toEqual(["1,240", "January", "18", "฿4,200", "Paid 5 Feb"]);
    // Each group is a div of dt + dd inside the dl.
    expect([...dl.children].every((group) => group.tagName === "DIV" && group.firstElementChild?.tagName === "DT")).toBe(true);
    expect($$("dt button").map((b) => b.getAttribute("aria-label"))).toEqual(["About clicks", "How earnings work"]);
    expect(dl.getAttribute("style")).toContain("--stat-count: 3");
  });
});

describe("HoldButton tone", () => {
  const copy: HoldButtonCopy = { hint: "Hold for 1 s.", holding: "Keep holding", seconds: (s) => `${s} s`, busy: "Saving…", done: "Done.", fallback: "Confirm without holding" };
  const holdButton = () => $<HTMLButtonElement>("[data-hold]")!;
  const fill = () => holdButton().querySelector("span[aria-hidden]")!;
  const show = (tone?: "destructive" | "calm") =>
    render(h(HoldButton, { "data-hold": "", label: "Hold to mark paid", doneLabel: "Paid", copy, tone, onConfirm: () => true }));

  it("keeps today's red face by default", async () => {
    await show();
    // The exact classes the button had before `tone` existed.
    expect(classes(holdButton())).toEqual(new Set([
      "relative", "grid", "min-h-12", "w-full", "touch-manipulation", "select-none", "overflow-hidden", "rounded-xl", "border-[1.5px]",
      "border-destructive", "bg-background", "text-[15px]", "font-semibold", "text-destructive", "[-webkit-touch-callout:none]",
      "focus-visible:outline-none", "focus-visible:ring-2", "focus-visible:ring-ring", "focus-visible:ring-offset-2",
      "cursor-pointer", "disabled:cursor-not-allowed", "aria-disabled:cursor-default",
    ]));
    expect(classes(fill()).has("bg-destructive")).toBe(true);
    expect(PLAIN_CONFIRM).toBe(PLAIN_CONFIRM_TONE.destructive);
    expect(PLAIN_CONFIRM).toContain("text-destructive");
  });

  it("calm uses the primary tokens for border, fill, text and the plain confirm", async () => {
    await show("calm");
    const own = classes(holdButton());
    expect(own.has("border-primary") && own.has("text-primary")).toBe(true);
    expect([...own].some((c) => c.includes("destructive"))).toBe(false);
    expect(classes(fill()).has("bg-primary")).toBe(true);
    expect(holdButton().querySelectorAll("span[aria-hidden]")[1]!.getAttribute("class")).toContain("text-primary-foreground");
    expect(PLAIN_CONFIRM_TONE.calm).toContain("border-primary/50");
    expect(PLAIN_CONFIRM_TONE.calm).not.toContain("destructive");
  });

  it("a calm hold confirms after one second", async () => {
    vi.useFakeTimers();
    const confirm = vi.fn(() => true);
    await render(h(HoldButton, { label: "Hold to mark paid", doneLabel: "Paid", copy, tone: "calm", onConfirm: confirm }));
    await key(buttonNamed("Hold to mark paid") ?? $("button"), "Enter");
    await tick(999);
    expect(confirm).not.toHaveBeenCalled();
    await tick(1);
    expect(confirm).toHaveBeenCalledTimes(1);
  });

  it("the calm fallback swaps in a plain primary confirm", async () => {
    const confirm = vi.fn(() => true);
    function Payout() {
      const [plain, setPlain] = useState(false);
      return plain
        ? h(Button, { variant: "outline", className: PLAIN_CONFIRM_TONE.calm, onClick: confirm }, "Mark paid")
        : h(HoldButton, { label: "Hold to mark paid", doneLabel: "Paid", copy, tone: "calm", onConfirm: confirm, onFallback: () => setPlain(true) });
    }
    await render(h(Payout));
    await click(buttonNamed("Confirm without holding"));
    const plain = buttonNamed("Mark paid")!;
    expect(classes(plain).has("text-primary")).toBe(true);
    await click(plain);
    expect(confirm).toHaveBeenCalledTimes(1);
  });
});

describe("QrCode", () => {
  it("draws the encoder's path with its label on a white quiet zone", async () => {
    await render(h(QrCode, { value: "https://example.test/p/somchai", label: "QR for SOMCHAI", className: "size-40" }));
    const svg = $("svg")!;
    expect(svg.getAttribute("role")).toBe("img");
    expect(svg.getAttribute("aria-label")).toBe("QR for SOMCHAI");
    const { size, path } = buildQrMatrix("https://example.test/p/somchai");
    expect(svg.getAttribute("viewBox")).toBe(`-4 -4 ${size + 8} ${size + 8}`);
    expect(svg.querySelector("rect")!.getAttribute("fill")).toBe("#fff");
    expect(svg.querySelector("path")!.getAttribute("d")).toBe(path);
  });

  it("re-encodes when the payload changes", async () => {
    await render(h(QrCode, { value: "https://example.test/a", label: "QR" }));
    const before = $("path")!.getAttribute("d");
    await render(h(QrCode, { value: "https://example.test/b?lang=zh", label: "QR" }));
    const after = $("path")!.getAttribute("d");
    expect(after).not.toBe(before);
    expect(after).toBe(buildQrMatrix("https://example.test/b?lang=zh").path);
  });

  it("renders nothing for a value too long to encode", async () => {
    await render(h(QrCode, { value: "x".repeat(5000), label: "QR" }));
    expect($("svg")).toBeNull();
  });
});

describe("ProgressPlan", () => {
  const steps = (stayed: boolean): ProgressStep[] => [
    { id: "open", title: "Opened your link", detail: "12 Jan", status: "done" },
    { id: "book", title: "Booked a stay", status: "done" },
    { id: "stay", title: stayed ? "Stayed" : "Staying", status: stayed ? "done" : "running" },
    { id: "credit", title: "฿500 credit", detail: "7 days after check-out", status: stayed ? "done" : "pending" },
  ];
  const live = () => $("[aria-live]")!.textContent;
  const header = () => $<HTMLButtonElement>("[aria-expanded]");

  it("shows each step's status and announces the running one", async () => {
    await render(h(ProgressPlan, { title: "P.", steps: steps(false) }));
    expect($$("li").map((li) => li.dataset.state)).toEqual(["done", "done", "running", "pending"]);
    expect($("ol")!.getAttribute("aria-label")).toBe("P.");
    expect($$("li p:first-child").map((p) => p.textContent)).toEqual([
      "Opened your link, done", "Booked a stay, done", "Staying, in progress", "฿500 credit, not yet",
    ]);
    expect($("[data-slot=progress-plan]")!.textContent).toContain("Step 3 of 4");
    expect(live()).toBe("Step 3 of 4 · Staying");
    // Nothing to fold while it runs.
    expect(header()).toBeNull();
  });

  it("folds a moment after the last step is done, and its header opens it again", async () => {
    vi.useFakeTimers();
    await render(h(ProgressPlan, { title: "P.", steps: steps(false) }));
    await render(h(ProgressPlan, { title: "P.", steps: steps(true) }));
    expect(live()).toBe("Done · 4 steps");
    expect(header()!.getAttribute("aria-expanded")).toBe("true");
    expect($$("li")).toHaveLength(4);
    await tick(1200);
    expect(header()!.getAttribute("aria-expanded")).toBe("false");
    expect($$("li")).toHaveLength(0);
    await click(header());
    expect(header()!.getAttribute("aria-expanded")).toBe("true");
    expect($$("li")).toHaveLength(4);
  });

  it("starts folded when it arrives finished", async () => {
    await render(h(ProgressPlan, { title: "P.", steps: steps(true), copy: {
      progress: (step, total) => `ขั้น ${step}/${total}`, finished: (total) => `ครบ ${total} ขั้น`, statuses: { done: "เสร็จ", running: "กำลังทำ", pending: "ยัง" },
    } }));
    expect(header()!.getAttribute("aria-expanded")).toBe("false");
    expect(header()!.textContent).toContain("ครบ 4 ขั้น");
    expect($$("li")).toHaveLength(0);
  });
});

describe("NotificationStack", () => {
  const items: StackItem[] = [
    { id: "a", title: "Aroma massage 60 min", body: "A guest booked with your code.", time: "now" },
    { id: "b", title: "฿1,200 approved", body: "Ready for the next payday.", time: "2 h" },
    { id: "c", title: "Statement ready", body: "January", time: "1 Feb" },
  ];
  const cards = () => $$("li");
  const show = (onDismiss = vi.fn()) => render(h(NotificationStack, { items, label: "Since your last visit", onDismiss }));

  it("shows the newest card in front, the rest inert behind it, and fans them out on Show all", async () => {
    await show();
    expect($("ol")!.getAttribute("aria-label")).toBe("Since your last visit");
    expect(cards().map((li) => li.inert)).toEqual([false, true, true]);
    const toggle = buttonNamed("Show all 3")!;
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    await click(toggle);
    expect(cards().map((li) => li.inert)).toEqual([false, false, false]);
    expect(buttonNamed("Show less")!.getAttribute("aria-expanded")).toBe("true");
  });

  it("× dismisses a card, reports it and moves focus to the next card", async () => {
    vi.useFakeTimers();
    const onDismiss = vi.fn();
    await show(onDismiss);
    const close = buttonNamed("Dismiss Aroma massage 60 min")!;
    close.focus();
    await click(close);
    await tick(220);
    expect(onDismiss).toHaveBeenCalledWith("a");
    expect(cards()).toHaveLength(2);
    expect(cards()[0]!.inert).toBe(false);
    expect(document.activeElement).toBe(buttonNamed("Dismiss ฿1,200 approved"));
  });

  it("a sideways swipe dismisses the front card; a short one springs back", async () => {
    vi.useFakeTimers();
    const onDismiss = vi.fn();
    await show(onDismiss);
    const front = () => cards()[0]!.firstElementChild!;
    await pointer(front(), "pointerdown", 0);
    await pointer(front(), "pointermove", 40);
    await pointer(front(), "pointerup", 40);
    await tick(220);
    expect(onDismiss).not.toHaveBeenCalled();
    await pointer(front(), "pointerdown", 0);
    await pointer(front(), "pointermove", 20);
    await pointer(front(), "pointermove", 160);
    await pointer(front(), "pointerup", 160);
    await tick(220);
    expect(onDismiss).toHaveBeenCalledWith("a");
    expect(cards()).toHaveLength(2);
  });
});

describe("MetricChart", () => {
  // 60 days of two parts in satang: spa ฿(100 + day) and stays ฿1,000, so every total is known.
  const DAY = 86_400_000;
  const data: MetricPoint[] = Array.from({ length: 60 }, (_, i) => ({
    date: new Date(Date.UTC(2027, 0, 1) + i * DAY).toISOString().slice(0, 10),
    parts: [(100 + i) * 100, 1000 * 100],
  }));
  const baht = (satang: number) => formatMoney(satang, "THB", { locale: "en" });
  const total = (days: number) => data.slice(-days).reduce((sum, p) => sum + p.parts[0] + p.parts[1], 0);
  const slider = () => $('[role="slider"]')!;
  const read = (i: number) => `${formatDate(data[i].date, { locale: "en", style: "short", weekday: true })}: ${baht(data[i].parts[0] + data[i].parts[1])}`;

  it("switches periods on the segmented toggle and reads each day with the arrow keys", async () => {
    await render(h(MetricChart, { label: "Earnings", segments: ["Spa", "Stays"], data, events: [{ date: data[58].date, label: "Reel: villa breakfast" }], periods: [7, 30], defaultPeriod: 30 }));
    expect(slider().getAttribute("aria-valuetext")).toBe(`${baht(total(30))} in total`);
    expect(slider().getAttribute("aria-label")).toContain("last 30 days");
    expect($("[aria-live]")!.textContent).toBe("vs previous 30 days");
    // Breakdown rows: each segment's share of the period.
    expect($$("li")).toHaveLength(2);

    await click($$<HTMLButtonElement>('[role="radio"]').find((b) => b.textContent === "7D"));
    expect(slider().getAttribute("aria-label")).toContain("last 7 days");
    expect(slider().getAttribute("aria-valuetext")).toBe(`${baht(total(7))} in total`);
    expect($("[aria-live]")!.textContent).toBe("vs previous 7 days");

    slider().focus();
    await key(slider(), "ArrowLeft");
    expect(slider().getAttribute("aria-valuenow")).toBe("7");
    expect(slider().getAttribute("aria-valuetext")).toBe(read(59));
    await key(slider(), "ArrowLeft");
    expect(slider().getAttribute("aria-valuetext")).toBe(`${read(58)}, Reel: villa breakfast`);
    // The caption is live: the day against the same day of the week before.
    expect($("[aria-live]")!.textContent).toBe(`${formatDate(data[58].date, { locale: "en", style: "short", weekday: true })} vs ${formatDate(data[51].date, { locale: "en", style: "short" })} · Reel: villa breakfast`);
    await key(slider(), "Home");
    expect(slider().getAttribute("aria-valuetext")).toBe(read(53));
    await key(slider(), "Escape");
    expect(slider().getAttribute("aria-valuetext")).toBe(`${baht(total(7))} in total`);
  });

  it("speaks Thai with TH_COPY and shows whole baht", async () => {
    const odd = data.map((p) => ({ ...p, parts: [p.parts[0] + 49, p.parts[1]] }));
    await render(h(MetricChart, { label: "ค่าคอม", segments: ["สปา", "ห้องพัก"], data: odd, copy: TH_COPY }));
    expect($$('[role="radio"]').map((b) => b.textContent)).toEqual(["7 วัน", "30 วัน"]);
    expect($("[aria-live]")!.textContent).toBe("เทียบ 30 วันก่อนหน้า");
    expect(slider().getAttribute("aria-valuetext")).toMatch(/^฿[\d,]+ รวม$/);
  });
});

describe("StackPanel", () => {
  const pick = vi.fn();
  const line = vi.fn();
  const pages: Record<string, StackPage> = {
    root: { title: "Settings", sections: [
      { title: "Payouts", rows: [{ id: "payout", label: "Payout account", detail: "PromptPay ··5521", to: "payout" }], footer: "Used only to pay you." },
      { rows: [{ id: "line", label: "LINE alerts", checked: true, onSelect: line }] },
    ] },
    payout: { title: "Payout account", sections: [{ rows: [
      { id: "promptpay", label: "PromptPay", selected: true, onSelect: pick },
      { id: "bank", label: "Bank account", selected: false, onSelect: pick },
    ] }] },
  };
  const heading = () => $("h2")!;

  it("opens a page with focus on its heading, and Back slides home to the row that opened it", async () => {
    await render(h(StackPanel, { pages, root: "root" }));
    expect(heading().textContent).toBe("Settings");
    const toggle = $('[role="switch"]')!;
    expect(toggle.getAttribute("aria-checked")).toBe("true");
    await click(toggle);
    expect(line).toHaveBeenCalledTimes(1);

    await click($('[data-row="payout"]'));
    expect(heading().textContent).toBe("Payout account");
    expect(document.activeElement).toBe(heading());
    expect($$("[aria-pressed]").map((b) => b.getAttribute("aria-pressed"))).toEqual(["true", "false"]);
    await click(buttonNamed("Bank account"));
    expect(pick).toHaveBeenCalledTimes(1);

    await click(buttonNamed("Back to Settings"));
    expect(heading().textContent).toBe("Settings");
    expect(document.activeElement).toBe($('[data-row="payout"]'));
    expect(buttonNamed("Back to Settings")).toBeUndefined();
  });

  it("Escape goes back too", async () => {
    await render(h(StackPanel, { pages, root: "root" }));
    await click($('[data-row="payout"]'));
    await key(heading(), "Escape");
    expect(heading().textContent).toBe("Settings");
  });
});

describe("TransferSteps", () => {
  const steps: TransferStep[] = [
    { title: "เจ้าของรีสอร์ทอนุมัติ", detail: "11 รายการ" },
    { title: "หัก ณ ที่จ่าย ฿0.00" },
    { title: "โอนแล้ว", detail: "PromptPay ··5521" },
    { title: "เงินเข้าบัญชี" },
  ];
  const statusLabels = { processing: "กำลังโอน", completed: "เงินเข้าแล้ว", failed: "ไม่สำเร็จ" };
  const show = (status: "processing" | "completed" | "failed", done?: number) => render(h(TransferSteps, {
    status, done, amount: 1_234_500, steps, statusLabels, locale: "th", reference: "KB-2701-0088", note: "ค่าคอม ม.ค. 2570",
    from: { bank: "KBank", account: "··4410", name: "360 Tour" }, to: { bank: "PromptPay", account: "··5521", name: "สมชาย ใ." },
  }));
  const states = () => $$("li").map((li) => li.dataset.state);

  it("labels each status and marks the steps it is given", async () => {
    await show("processing");
    expect(states()).toEqual(["done", "done", "done", "active"]);
    expect($("output")!.textContent).toBe("กำลังโอน: เงินเข้าบัญชี");
    expect(document.body.textContent).toContain(formatMoney(1_234_500, "THB", { locale: "th", decimals: "always" }));
    expect(document.body.textContent).toContain("KBank ··4410 → PromptPay ··5521");
    await show("completed");
    expect(states()).toEqual(["done", "done", "done", "done"]);
    expect($("output")!.textContent).toBe("เงินเข้าแล้ว");
    await show("failed", 2);
    expect(states()).toEqual(["done", "done", "failed", "pending"]);
    expect($("output")!.textContent).toBe("ไม่สำเร็จ: โอนแล้ว");
    expect($$("li p:first-child").map((p) => p.textContent)[2]).toBe("โอนแล้ว, failed");
  });
});

describe("ContactSheet", () => {
  const frames: ContactFrame[] = Array.from({ length: 5 }, (_, i) => ({ id: `f${i}`, src: `/media-kit/photo-${i}.jpg`, alt: `Photo ${i}` }));
  const frame = (i: number) => $$<HTMLButtonElement>("button[aria-label^='Photo ']")[i]!;
  const tally = () => $("[aria-live]")!.textContent;
  const loupe = () => $$("div[aria-hidden]").find((el) => el.style.width === "128px");

  it("picks, strikes and clears frames, and hands the picked ones to onDownload", async () => {
    const onDownload = vi.fn();
    await render(h(ContactSheet, { frames, onDownload, defaultMarks: { f4: "strike" } }));
    expect($$('[role="group"]').map((g) => g.getAttribute("aria-label"))).toEqual(["Strip 1", "Strip 2"]);
    expect(tally()).toBe("0 picked · 1 struck");
    expect(buttonNamed("Download 0")!.disabled).toBe(true);

    await click(frame(0));
    expect(frame(0).getAttribute("aria-label")).toBe("Photo 1: Photo 0, picked");
    await click(frame(0));
    expect(frame(0).getAttribute("aria-label")).toBe("Photo 1: Photo 0, struck");
    await click(frame(0));
    expect(frame(0).getAttribute("aria-label")).toBe("Photo 1: Photo 0");
    await key(frame(2), "p");
    await key(frame(3), "x");
    expect(tally()).toBe("1 picked · 2 struck");
    await key(frame(3), "Backspace");
    expect(tally()).toBe("1 picked · 1 struck");

    await click(buttonNamed("Download 1"));
    expect(onDownload).toHaveBeenCalledWith([frames[2]]);
    expect(buttonNamed("Downloaded")).toBeTruthy();
    await click(buttonNamed("Clear"));
    expect(tally()).toBe("0 picked · 0 struck");
    expect(buttonNamed("Clear")!.disabled).toBe(true);
  });

  it("shows a loupe from the frame's own URL under the mouse, and none once it is off", async () => {
    await render(h(ContactSheet, { frames, onDownload: vi.fn() }));
    expect(frame(1).querySelector("span")!.style.backgroundImage).toContain("/media-kit/photo-1.jpg");
    await act(async () => { frame(1).dispatchEvent(new PointerEvent("pointermove", { bubbles: true, pointerType: "mouse", clientX: 10, clientY: 10 })); });
    expect(loupe()?.style.backgroundImage).toContain("/media-kit/photo-1.jpg");
    // React builds onPointerLeave from pointerout.
    await act(async () => { frame(1).dispatchEvent(new PointerEvent("pointerout", { bubbles: true, pointerType: "mouse", relatedTarget: document.body })); });
    expect(loupe()).toBeUndefined();
    await click(buttonNamed("Loupe"));
    expect(buttonNamed("Loupe")!.getAttribute("aria-pressed")).toBe("false");
    await act(async () => { frame(1).dispatchEvent(new PointerEvent("pointermove", { bubbles: true, pointerType: "mouse", clientX: 10, clientY: 10 })); });
    expect(loupe()).toBeUndefined();
  });
});
