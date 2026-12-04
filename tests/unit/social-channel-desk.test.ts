import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { adminReplyCounterText } from "convex/shared/adminReply";
import { deliverAdminReply, PartialReplyDeliveryError } from "@/lib/admin/reply-delivery";
import { LinePushQuotaView } from "@/components/admin/LinePushQuotaNotice";

describe("staff reply delivery addressing and Instagram UTF-8 part tracking", () => {
  it("addresses WhatsApp BSUID via recipient and uses conversation accountId over env default", async () => {
    const send = vi.fn<typeof fetch>().mockResolvedValue(new Response("{}"));
    await deliverAdminReply(
      {
        channel: "whatsapp",
        recipient: "TH.1234567890123456",
        accountId: "phone-id-from-session",
        content: "We checked availability for you.",
        requestId: "req-wa-bsuid",
      },
      { WHATSAPP_ACCESS_TOKEN: "wa-tok", WHATSAPP_PHONE_NUMBER_ID: "fallback-phone-id" },
      send,
    );

    expect(send).toHaveBeenCalledOnce();
    const [url, init] = send.mock.calls[0];
    expect(url).toContain("/phone-id-from-session/messages");
    const body = JSON.parse(String(init?.body));
    expect(body).toEqual({
      messaging_product: "whatsapp",
      recipient_type: "individual",
      recipient: "TH.1234567890123456",
      type: "text",
      text: { preview_url: true, body: "We checked availability for you." },
    });
    expect(body.to).toBeUndefined();
  });

  it("addresses legacy WhatsApp phone numbers via to", async () => {
    const send = vi.fn<typeof fetch>().mockResolvedValue(new Response("{}"));
    await deliverAdminReply(
      {
        channel: "whatsapp",
        recipient: "66812345678",
        content: "Hello!",
        requestId: "req-wa-phone",
      },
      { WHATSAPP_ACCESS_TOKEN: "wa-tok", WHATSAPP_PHONE_NUMBER_ID: "default-phone-id" },
      send,
    );

    const [url, init] = send.mock.calls[0];
    expect(url).toContain("/default-phone-id/messages");
    const body = JSON.parse(String(init?.body));
    expect(body.to).toBe("66812345678");
    expect(body.recipient).toBeUndefined();
  });

  it("reports PartialReplyDeliveryError when Instagram accepts part 1 and fails on part 2", async () => {
    const content = `${"ก".repeat(332)}🏖️${"ข".repeat(68)}`;
    const send = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response("{}"))
      .mockResolvedValueOnce(new Response("server error", { status: 500 }));

    let caught: unknown;
    try {
      await deliverAdminReply(
        { channel: "instagram", recipient: "ig-user-1", content, requestId: "req-ig-partial" },
        { INSTAGRAM_ACCESS_TOKEN: "ig-tok" },
        send,
      );
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(PartialReplyDeliveryError);
    expect(caught).toMatchObject({
      channel: "instagram",
      acceptedParts: 1,
      totalParts: 2,
    });
    expect((caught as Error).message).toContain("accepted 1 of 2");
    expect(send).toHaveBeenCalledTimes(2);
  });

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
  it("renders normal, low (<10%), exhausted, unlimited and error states honestly", () => {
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
    expect(normalHtml).toContain("LINE push quota: 150 of 200 remaining");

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
