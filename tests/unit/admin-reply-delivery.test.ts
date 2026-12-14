import { describe, expect, it, vi } from "vitest";
import { deliverAdminReply, PartialReplyDeliveryError } from "@/lib/admin/reply-delivery";

describe("admin reply delivery", () => {
  it("sends a LINE push message to the session recipient", async () => {
    const send = vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status: 200 }));
    await deliverAdminReply(
      {
        channel: "line",
        recipient: "Uline123",
        content: "Hello from admin",
        requestId: "ad7d4fca-4b09-4286-a125-f3e60b03ce06",
      },
      { LINE_CHANNEL_ACCESS_TOKEN: "test-token" },
      send,
    );

    expect(send).toHaveBeenCalledOnce();
    const [url, options] = send.mock.calls[0];
    expect(url).toBe("https://api.line.me/v2/bot/message/push");
    expect(options?.headers).toMatchObject({
      authorization: "Bearer test-token",
      "x-line-retry-key": "ad7d4fca-4b09-4286-a125-f3e60b03ce06",
    });
    expect(JSON.parse(String(options?.body))).toEqual({
      to: "Uline123",
      messages: [{ type: "text", text: "Hello from admin" }],
    });
  });

  it("routes multi-resort LINE push messages by destination token and rejects unknown, mismatched or ambiguous accounts before sending", async () => {
    const send = vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status: 200 }));
    const multiEnv = {
      LINE_CHANNEL_ACCESS_TOKENS: JSON.stringify({ "U-north": "tok-north", "U-south": "tok-south" }),
    };

    await deliverAdminReply(
      { channel: "line", recipient: "Uguest1", accountId: "U-north", content: "North hello", requestId: "req-line-north" },
      multiEnv,
      send,
    );
    await deliverAdminReply(
      { channel: "line", recipient: "Uguest1", accountId: "U-south", content: "South hello", requestId: "req-line-south" },
      multiEnv,
      send,
    );
    expect(send).toHaveBeenCalledTimes(2);
    expect(send.mock.calls[0][1]?.headers).toMatchObject({ authorization: "Bearer tok-north", "x-line-retry-key": "req-line-north" });
    expect(send.mock.calls[1][1]?.headers).toMatchObject({ authorization: "Bearer tok-south", "x-line-retry-key": "req-line-south" });

    // Unknown destination and legacy empty destination fail BEFORE calling transport in multi-account mode.
    await expect(
      deliverAdminReply(
        { channel: "line", recipient: "Uguest1", accountId: "U-unknown", content: "Hi", requestId: "req-line-unknown" },
        multiEnv,
        send,
      ),
    ).rejects.toThrow(/LINE account mismatch/);
    await expect(
      deliverAdminReply(
        { channel: "line", recipient: "Uguest1", content: "Hi", requestId: "req-line-legacy" },
        multiEnv,
        send,
      ),
    ).rejects.toThrow(/multiple accounts are configured/);
    expect(send).toHaveBeenCalledTimes(2);

    // Pinned LINE_CHANNEL_DESTINATION allows legacy empty threads in multi-account mode and rejects mismatches in single-channel mode.
    await deliverAdminReply(
      { channel: "line", recipient: "Uguest1", content: "Legacy pinned", requestId: "req-line-pinned-legacy" },
      { ...multiEnv, LINE_CHANNEL_DESTINATION: "U-north" },
      send,
    );
    expect(send).toHaveBeenCalledTimes(3);
    expect(send.mock.calls[2][1]?.headers).toMatchObject({ authorization: "Bearer tok-north" });

    await expect(
      deliverAdminReply(
        { channel: "line", recipient: "Uguest1", accountId: "U-south", content: "Wrong bot", requestId: "req-line-pinned-mismatch" },
        { LINE_CHANNEL_ACCESS_TOKEN: "tok-north", LINE_CHANNEL_DESTINATION: "U-north" },
        send,
      ),
    ).rejects.toThrow(/LINE account mismatch/);
    expect(send).toHaveBeenCalledTimes(3);

    // Malformed token map rejects before sending even if single token exists.
    await expect(
      deliverAdminReply(
        { channel: "line", recipient: "Uguest1", accountId: "U-north", content: "Bad map", requestId: "req-line-bad-map" },
        { LINE_CHANNEL_ACCESS_TOKEN: "tok-north", LINE_CHANNEL_ACCESS_TOKENS: "{bad" },
        send,
      ),
    ).rejects.toThrow(/invalid/);
    expect(send).toHaveBeenCalledTimes(3);
  });

  it("does not call a channel API for web replies", async () => {
    const send = vi.fn<typeof fetch>();
    await deliverAdminReply(
      { channel: "web", recipient: null, content: "Hello", requestId: "reply" },
      {},
      send,
    );
    expect(send).not.toHaveBeenCalled();
  });

  it("surfaces a rejected provider reply with a human-friendly channel name", async () => {
    const send = vi.fn<typeof fetch>().mockResolvedValue(new Response("bad", { status: 403 }));
    await expect(
      deliverAdminReply(
        { channel: "line", recipient: "Uline123", content: "Hello", requestId: "reply" },
        { LINE_CHANNEL_ACCESS_TOKEN: "test-token" },
        send,
      ),
    ).rejects.toThrow("LINE rejected the reply (403)");
  });

  it("routes Messenger and Instagram replies to the conversation account, rejects mismatches before sending, and preserves legacy /me", async () => {
    const send = vi.fn<typeof fetch>().mockResolvedValue(new Response("{}"));
    // Legacy single-provider deployment with no accountId uses /me/messages.
    await deliverAdminReply(
      { channel: "facebook", recipient: "psid-1", content: "Hello", requestId: "req-fb-legacy" },
      { FACEBOOK_ACCESS_TOKEN: "fb-tok" },
      send,
    );
    expect(send.mock.calls[0][0]).toBe("https://graph.facebook.com/v25.0/me/messages");

    // Conversation with accountId targets /{accountId}/messages.
    await deliverAdminReply(
      { channel: "facebook", recipient: "psid-1", accountId: "page-1", content: "Hello", requestId: "req-fb-scoped" },
      { FACEBOOK_ACCESS_TOKEN: "fb-tok", FACEBOOK_PAGE_ID: "page-1" },
      send,
    );
    expect(send.mock.calls[1][0]).toBe("https://graph.facebook.com/v25.0/page-1/messages");

    // Mismatched FACEBOOK_PAGE_ID rejects BEFORE sending.
    await expect(
      deliverAdminReply(
        { channel: "facebook", recipient: "psid-1", accountId: "page-2", content: "Hello", requestId: "req-fb-mismatch" },
        { FACEBOOK_ACCESS_TOKEN: "fb-tok", FACEBOOK_PAGE_ID: "page-1" },
        send,
      ),
    ).rejects.toThrow(/Facebook Messenger account mismatch/);
    expect(send).toHaveBeenCalledTimes(2);

    // Multi-account Instagram token map selects the matching account token and rejects unknown accounts before sending.
    await deliverAdminReply(
      { channel: "instagram", recipient: "ig-user-1", accountId: "ig-acct-2", content: "Sawasdee", requestId: "req-ig-map" },
      { INSTAGRAM_ACCESS_TOKENS: JSON.stringify({ "ig-acct-1": "tok-1", "ig-acct-2": "tok-2" }) },
      send,
    );
    expect(send.mock.calls[2][0]).toBe("https://graph.instagram.com/v25.0/ig-acct-2/messages");
    expect(send.mock.calls[2][1]?.headers).toMatchObject({ authorization: "Bearer tok-2" });

    await expect(
      deliverAdminReply(
        { channel: "instagram", recipient: "ig-user-1", accountId: "ig-acct-unknown", content: "Sawasdee", requestId: "req-ig-bad" },
        { INSTAGRAM_ACCESS_TOKENS: JSON.stringify({ "ig-acct-1": "tok-1" }) },
        send,
      ),
    ).rejects.toThrow(/Instagram account mismatch/);
    expect(send).toHaveBeenCalledTimes(3);
  });

  it("returns Meta message ids for delivery statuses, including parts accepted before a partial failure", async () => {
    const whatsapp = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ messages: [{ id: "wamid.1" }] }));
    expect(await deliverAdminReply(
      { channel: "whatsapp", recipient: "66812345678", content: "Hello", requestId: "req-wa" },
      { WHATSAPP_ACCESS_TOKEN: "wa-tok", WHATSAPP_PHONE_NUMBER_ID: "wa-phone" },
      whatsapp,
    )).toEqual({ partsSent: 1, providerMessageIds: ["wamid.1"] });

    const line = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ sentMessages: [{ id: "line-1" }] }));
    expect(await deliverAdminReply(
      { channel: "line", recipient: "U1", content: "Hello", requestId: "req-line" },
      { LINE_CHANNEL_ACCESS_TOKEN: "tok" },
      line,
    )).toEqual({ partsSent: 1, providerMessageIds: [] });

    const instagram = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ message_id: "mid.1" }))
      .mockResolvedValueOnce(new Response("bad", { status: 400 }));
    const partial = await deliverAdminReply(
      { channel: "instagram", recipient: "ig-1", content: "x".repeat(1500), requestId: "req-ig-partial" },
      { INSTAGRAM_ACCESS_TOKEN: "ig-tok" },
      instagram,
    ).catch((error: unknown) => error);
    expect(partial).toBeInstanceOf(PartialReplyDeliveryError);
    expect((partial as PartialReplyDeliveryError).providerMessageIds).toEqual(["mid.1"]);
  });

  it("warns staff to check the channel on 5xx and network failures instead of claiming explicit rejection", async () => {
    const serverError = vi.fn<typeof fetch>().mockResolvedValue(new Response("upstream", { status: 503 }));
    await expect(
      deliverAdminReply(
        { channel: "facebook", recipient: "psid-1", content: "Hello", requestId: "req-fb-503" },
        { FACEBOOK_ACCESS_TOKEN: "fb-tok" },
        serverError,
      ),
    ).rejects.toThrow("Facebook Messenger did not confirm delivery (503). Check Facebook Messenger before resending.");

    const timeoutError = vi.fn<typeof fetch>().mockRejectedValue(new DOMException("Timed out", "TimeoutError"));
    await expect(
      deliverAdminReply(
        { channel: "instagram", recipient: "ig-1", content: "Hello", requestId: "req-ig-timeout" },
        { INSTAGRAM_ACCESS_TOKEN: "ig-tok" },
        timeoutError,
      ),
    ).rejects.toThrow("Instagram delivery could not be confirmed. Check Instagram before resending.");
  });
});
