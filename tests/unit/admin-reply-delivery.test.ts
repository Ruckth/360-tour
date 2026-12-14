import { describe, expect, it, vi } from "vitest";
import { sendStaffReply, type StaffReply } from "convex/messaging/channels/staffReply";

const reply = (overrides: Partial<StaffReply>): StaffReply => ({
  channel: "line", recipient: "Uline123", accountId: null, content: "Hello", requestId: "reply", ...overrides,
});

describe("staff channel reply delivery from Convex", () => {
  it("sends a LINE push with the request id as its retry key", async () => {
    const send = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ sentMessages: [{ id: "line-1" }] }));
    const result = await sendStaffReply(
      reply({ content: "Hello from admin", requestId: "ad7d4fca-4b09-4286-a125-f3e60b03ce06" }),
      { LINE_CHANNEL_ACCESS_TOKEN: "test-token" },
      send,
    );
    // LINE ids are not Meta delivery ids, so none are recorded.
    expect(result).toEqual({ partsSent: 1, providerMessageIds: [] });
    const [url, options] = send.mock.calls[0];
    expect(url).toBe("https://api.line.me/v2/bot/message/push");
    expect(options?.headers).toMatchObject({ authorization: "Bearer test-token", "x-line-retry-key": "ad7d4fca-4b09-4286-a125-f3e60b03ce06" });
    expect(JSON.parse(String(options?.body))).toEqual({ to: "Uline123", messages: [{ type: "text", text: "Hello from admin" }] });
  });

  it("routes multi-account LINE pushes by destination and refuses unknown or ambiguous accounts before sending", async () => {
    const send = vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status: 200 }));
    const env = { LINE_CHANNEL_ACCESS_TOKENS: JSON.stringify({ "U-north": "tok-north", "U-south": "tok-south" }) };
    await sendStaffReply(reply({ accountId: "U-south", requestId: "req-south" }), env, send);
    expect(send.mock.calls[0][1]?.headers).toMatchObject({ authorization: "Bearer tok-south", "x-line-retry-key": "req-south" });
    expect((await sendStaffReply(reply({ accountId: "U-unknown" }), env, send)).failed).toMatch(/LINE account mismatch/);
    expect((await sendStaffReply(reply({}), env, send)).failed).toMatch(/multiple accounts are configured/);
    expect(send).toHaveBeenCalledOnce();
  });

  it("routes Messenger, Instagram and WhatsApp to the conversation account and refuses mismatches before sending", async () => {
    const send = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ message_id: "mid.1" }));
    await sendStaffReply(reply({ channel: "facebook", recipient: "psid-1" }), { FACEBOOK_ACCESS_TOKEN: "fb-tok" }, send);
    expect(send.mock.calls[0][0]).toBe("https://graph.facebook.com/v25.0/me/messages");
    expect(JSON.parse(String(send.mock.calls[0][1]?.body))).toEqual({ messaging_type: "RESPONSE", recipient: { id: "psid-1" }, message: { text: "Hello" } });

    const mismatch = await sendStaffReply(reply({ channel: "facebook", recipient: "psid-1", accountId: "page-2" }), { FACEBOOK_ACCESS_TOKEN: "fb-tok", FACEBOOK_PAGE_ID: "page-1" }, send);
    expect(mismatch).toEqual({ partsSent: 0, providerMessageIds: [], failed: expect.stringMatching(/Facebook Messenger account mismatch/) });

    await sendStaffReply(reply({ channel: "instagram", recipient: "ig-user-1", accountId: "ig-acct-2" }), { INSTAGRAM_ACCESS_TOKENS: JSON.stringify({ "ig-acct-1": "tok-1", "ig-acct-2": "tok-2" }) }, send);
    expect(send.mock.calls[1][0]).toBe("https://graph.instagram.com/v25.0/ig-acct-2/messages");
    expect(send.mock.calls[1][1]?.headers).toMatchObject({ authorization: "Bearer tok-2" });

    // WhatsApp BSUIDs go in `recipient`, phone numbers in `to`; the conversation's phone id wins over the default.
    await sendStaffReply(reply({ channel: "whatsapp", recipient: "TH.1234567890123456", accountId: "phone-from-session" }), { WHATSAPP_ACCESS_TOKEN: "wa-tok", WHATSAPP_PHONE_NUMBER_ID: "default-phone" }, send);
    expect(send.mock.calls[2][0]).toContain("/phone-from-session/messages");
    expect(JSON.parse(String(send.mock.calls[2][1]?.body))).toEqual({
      messaging_product: "whatsapp", recipient_type: "individual", recipient: "TH.1234567890123456", type: "text", text: { preview_url: true, body: "Hello" },
    });
    await sendStaffReply(reply({ channel: "whatsapp", recipient: "66812345678" }), { WHATSAPP_ACCESS_TOKEN: "wa-tok", WHATSAPP_PHONE_NUMBER_ID: "default-phone" }, send);
    expect(JSON.parse(String(send.mock.calls[3][1]?.body)).to).toBe("66812345678");
    expect(send).toHaveBeenCalledTimes(4);
  });

  it("returns the Meta message id of a sent reply", async () => {
    const send = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ messages: [{ id: "wamid.1" }] }));
    expect(await sendStaffReply(reply({ channel: "whatsapp", recipient: "66812345678" }), { WHATSAPP_ACCESS_TOKEN: "t", WHATSAPP_PHONE_NUMBER_ID: "p" }, send))
      .toEqual({ partsSent: 1, providerMessageIds: ["wamid.1"] });
  });

  it("reports a rejection with Meta's classified reason and an unconfirmed send without retrying", async () => {
    const rejected = vi.fn<typeof fetch>().mockResolvedValue(Response.json(
      { error: { code: 10, error_subcode: 2018278, message: "outside window", fbtrace_id: "trace-1" } }, { status: 400 }));
    const result = await sendStaffReply(reply({ channel: "facebook", recipient: "psid-1" }), { FACEBOOK_ACCESS_TOKEN: "t" }, rejected);
    expect(result.failed).toMatch(/^Facebook Messenger rejected the reply \(400\): The 24-hour messaging window has closed/);
    expect(result.providerMessageIds).toEqual([]);

    expect((await sendStaffReply(reply({}), { LINE_CHANNEL_ACCESS_TOKEN: "t" }, vi.fn<typeof fetch>().mockResolvedValue(new Response("bad", { status: 403 })))).failed)
      .toBe("LINE rejected the reply (403)");

    const serverError = vi.fn<typeof fetch>().mockResolvedValue(new Response("upstream", { status: 503 }));
    expect((await sendStaffReply(reply({ channel: "facebook", recipient: "psid-1" }), { FACEBOOK_ACCESS_TOKEN: "t" }, serverError)).failed)
      .toBe("Facebook Messenger did not confirm delivery (503). Check Facebook Messenger before resending.");
    const timeout = vi.fn<typeof fetch>().mockRejectedValue(new DOMException("Timed out", "TimeoutError"));
    expect((await sendStaffReply(reply({ channel: "instagram", recipient: "ig-1" }), { INSTAGRAM_ACCESS_TOKEN: "t" }, timeout)).failed)
      .toBe("Instagram delivery could not be confirmed. Check Instagram before resending.");
    // Uncertain sends are never retried.
    expect(serverError).toHaveBeenCalledOnce();
    expect(timeout).toHaveBeenCalledOnce();
  });

  it("sends a long Instagram reply in valid UTF-8 parts", async () => {
    const content = "ก".repeat(332) + "🏖️" + "ข".repeat(68);
    const received: string[] = [];
    const send: typeof fetch = async (_url, init) => {
      received.push(JSON.parse(String(init?.body)).message.text);
      return Response.json({ message_id: `mid.${received.length}` });
    };
    const result = await sendStaffReply(reply({ channel: "instagram", recipient: "guest", content }), { INSTAGRAM_ACCESS_TOKEN: "t" }, send);
    expect(result).toEqual({ partsSent: received.length, providerMessageIds: received.map((_, i) => `mid.${i + 1}`) });
    expect(received.length).toBeGreaterThan(1);
    for (const part of received) expect(new TextEncoder().encode(part).byteLength).toBeLessThanOrEqual(1000);
    expect(received.join("")).toBe(content);
  });

  it("stops a multipart reply at the first failed part and keeps the accepted part ids", async () => {
    const send = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ message_id: "mid.1" }))
      .mockResolvedValueOnce(new Response("server error", { status: 500 }));
    const result = await sendStaffReply(reply({ channel: "instagram", recipient: "ig-1", content: "x".repeat(1500) }), { INSTAGRAM_ACCESS_TOKEN: "t" }, send);
    expect(result).toEqual({
      partsSent: 1,
      providerMessageIds: ["mid.1"],
      failed: "Instagram accepted 1 of 2 message parts before failing. Check Instagram before resending. (Instagram did not confirm delivery (500). Check Instagram before resending.)",
    });
    expect(send).toHaveBeenCalledTimes(2);
  });
});
