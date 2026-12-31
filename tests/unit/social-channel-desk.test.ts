import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { adminReplyCounterText } from "convex/shared/adminReply";
import { LinePushQuotaView } from "@/components/admin/LinePushQuotaNotice";

describe("staff reply composer counters", () => {
  it("formats Instagram UTF-8 byte counter and multi-part notice for Thai drafts", () => {
    expect(adminReplyCounterText("instagram", "Hello")).toBeNull();
    expect(adminReplyCounterText("instagram", "ก".repeat(300))).toBe("900 of 1,000 UTF-8 bytes");
    expect(adminReplyCounterText("instagram", "ก".repeat(400))).toBe(
      "1,200 UTF-8 bytes · sends as 2 Instagram messages",
    );
    expect(adminReplyCounterText("line", "a".repeat(920))).toBe("920 of 1,000 characters");
  });
});

describe("LinePushQuotaView", () => {
  it("shows only a low, used-up or failed quota; the everyday number lives in Notifications (28)", () => {
    expect(renderToStaticMarkup(createElement(LinePushQuotaView, { status: { state: "idle" } }))).toBe("");
    expect(
      renderToStaticMarkup(
        createElement(LinePushQuotaView, { status: { state: "ready", quota: { state: "unconfigured" } } }),
      ),
    ).toBe("");

    const normalHtml = renderToStaticMarkup(
      createElement(LinePushQuotaView, {
        status: {
          state: "ready",
          quota: { state: "limited", limit: 200, used: 50, remaining: 150, remainingRatio: 0.75, low: false, exhausted: false, fetchedAt: 1 },
        },
      }),
    );
    expect(normalHtml).toBe("");
    expect(renderToStaticMarkup(createElement(LinePushQuotaView, {
      status: { state: "ready", quota: { state: "unlimited", used: 5, fetchedAt: 1 } },
    }))).toBe("");
    expect(renderToStaticMarkup(createElement(LinePushQuotaView, { status: { state: "loading" } }))).toBe("");

    const lowHtml = renderToStaticMarkup(
      createElement(LinePushQuotaView, {
        status: {
          state: "ready",
          quota: { state: "limited", limit: 200, used: 185, remaining: 15, remainingRatio: 0.075, low: true, exhausted: false, fetchedAt: 1 },
        },
      }),
    );
    expect(lowHtml).toContain("LINE push quota low: 15 of 200 remaining");
    expect(lowHtml).toContain("under 10% left");

    const exhaustedHtml = renderToStaticMarkup(
      createElement(LinePushQuotaView, {
        status: {
          state: "ready",
          quota: { state: "limited", limit: 200, used: 200, remaining: 0, remainingRatio: 0, low: false, exhausted: true, fetchedAt: 1 },
        },
      }),
    );
    expect(exhaustedHtml).toContain("LINE push quota exhausted (0 of 200 remaining)");

    const errorHtml = renderToStaticMarkup(
      createElement(LinePushQuotaView, {
        status: { state: "error", message: "LINE push quota lookup failed (503)" },
        onRefresh: () => {},
      }),
    );
    expect(errorHtml).toContain("LINE push quota lookup failed (503)");
    expect(errorHtml).toContain("Retry");
  });
});
