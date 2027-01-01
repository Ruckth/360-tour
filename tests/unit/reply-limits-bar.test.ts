// @vitest-environment happy-dom
import { CHAT_CHANNEL_LABELS, CHAT_REPLY_LIMIT_DEFAULTS } from "convex/shared/siteSettings";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { computeReplyLimitsBar, ReplyLimitsBar } from "@/components/admin/ReplyLimitsBar";

let host: HTMLDivElement;
let root: Root;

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

describe("computeReplyLimitsBar", () => {
  it("sums all five channel allowances and computes percentages matching the inputs", () => {
    const data = computeReplyLimitsBar({
      web: "500",
      line: "500",
      whatsapp: "500",
      facebook: "500",
      instagram: "500",
      perChat: "20",
    });
    expect(data.total).toBe(2500);
    expect(data.perChat).toBe(20);
    expect(data.segments).toHaveLength(5);
    expect(data.segments.reduce((sum, s) => sum + s.value, 0)).toBe(data.total);
    expect(data.segments.reduce((sum, s) => sum + s.share, 0)).toBeCloseTo(100, 6);
    expect(data.perChatPercent).toBeCloseTo((20 / 2500) * 100, 6);
  });

  it("clamps invalid/blank/negative values to zero without breaking total or tick", () => {
    const data = computeReplyLimitsBar({
      web: "1000",
      line: "",
      whatsapp: "-5",
      facebook: "abc",
      instagram: "250",
      perChat: "5000",
    });
    expect(data.total).toBe(1250);
    expect(data.perChat).toBe(5000);
    expect(data.perChatPercent).toBe(100);
    expect(data.segments.find((s) => s.key === "web")?.share).toBeCloseTo(80, 6);
    expect(data.segments.find((s) => s.key === "instagram")?.share).toBeCloseTo(20, 6);
  });

  it("handles an all-zero total cleanly", () => {
    const data = computeReplyLimitsBar({ web: "0", line: "0", whatsapp: "0", facebook: "0", instagram: "0", perChat: "20" });
    expect(data.total).toBe(0);
    expect(data.perChatPercent).toBeNull();
    expect(data.segments.every((s) => s.share === 0)).toBe(true);
  });
});

describe("ReplyLimitsBar", () => {
  it("renders five sized segments, live total, per-chat tick, and a complete screen-reader label", async () => {
    const values = Object.fromEntries(
      Object.entries(CHAT_REPLY_LIMIT_DEFAULTS).map(([k, v]) => [`chatReplyLimits.${k}`, String(v)]),
    );
    await act(async () => root.render(createElement(ReplyLimitsBar, { values })));

    const bar = host.querySelector('[role="img"]')!;
    const label = bar.getAttribute("aria-label")!;
    for (const name of Object.values(CHAT_CHANNEL_LABELS)) {
      expect(label).toContain(`${name} 500`);
    }
    expect(label).toContain("2,500");
    expect(label).toContain("20");

    const output = host.querySelector("output")!;
    expect(output.textContent).toContain("2,500");
    expect(host.querySelectorAll('[data-slot="reply-limit-segment"]')).toHaveLength(5);
    expect(host.querySelector('[data-slot="reply-limit-tick"]')).not.toBeNull();

    // Resizes live when typed before saving.
    values["chatReplyLimits.line"] = "1500";
    await act(async () => root.render(createElement(ReplyLimitsBar, { values: { ...values } })));
    expect(host.querySelector("output")!.textContent).toContain("3,500");
    const lineSeg = host.querySelector<HTMLElement>('[data-channel="line"]')!;
    expect(lineSeg.style.flexGrow).toBe("1500");
    expect(host.querySelector('[role="img"]')!.getAttribute("aria-label")).toContain("LINE 1,500");
  });
});
