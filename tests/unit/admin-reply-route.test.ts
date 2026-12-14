import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { constructed, authenticated, mutation, action, deliver } = vi.hoisted(() => ({
  constructed: vi.fn(),
  authenticated: vi.fn(),
  mutation: vi.fn(),
  action: vi.fn(),
  deliver: vi.fn(),
}));
vi.mock("convex/browser", () => ({
  ConvexHttpClient: class {
    constructor(url: string) {
      constructed(url);
    }
    setAuth(token: string) {
      authenticated(token);
    }
    mutation = mutation;
    action = action;
  },
}));
vi.mock("@/lib/admin/reply-delivery", async (importOriginal) => ({ ...(await importOriginal<object>()), deliverAdminReply: deliver }));
import { PartialReplyDeliveryError } from "@/lib/admin/reply-delivery";
import { sendAdminReply as POST } from "@/lib/server/http/admin-chat-reply.server";

function request() {
  return new Request("http://localhost/api/admin/chat/reply", {
    method: "POST",
    headers: { authorization: "Bearer test-admin-token", "content-type": "application/json" },
    body: JSON.stringify({
      sessionId: "test-session",
      requestId: "00000000-0000-4000-8000-000000000001",
      content: "A test reply",
    }),
  });
}

describe("admin reply endpoint configuration", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv("NEXT_PUBLIC_CONVEX_URL", undefined);
    vi.stubEnv("PUBLIC_CONVEX_URL", undefined);
    mutation.mockResolvedValueOnce({ state: "new", channel: "web" }).mockResolvedValueOnce(null);
    deliver.mockResolvedValue({ partsSent: 0, providerMessageIds: [] });
  });
  afterEach(() => vi.unstubAllEnvs());

  it("delivers and completes a reply when only the legacy URL used by the app is configured", async () => {
    vi.stubEnv("PUBLIC_CONVEX_URL", "https://legacy.convex.cloud");
    const response = await POST(request());
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true, channel: "web" });
    expect(constructed).toHaveBeenCalledWith("https://legacy.convex.cloud");
    expect(authenticated).toHaveBeenCalledWith("test-admin-token");
    expect(deliver).toHaveBeenCalledWith(expect.objectContaining({ channel: "web", content: "A test reply" }));
    expect(mutation).toHaveBeenCalledTimes(2);
  });

  it("prefers the current URL when both environment names exist", async () => {
    vi.stubEnv("NEXT_PUBLIC_CONVEX_URL", "https://current.convex.cloud");
    vi.stubEnv("PUBLIC_CONVEX_URL", "https://legacy.convex.cloud");
    expect((await POST(request())).status).toBe(200);
    expect(constructed).toHaveBeenCalledWith("https://current.convex.cloud");
  });

  it("hands email replies to the Convex transport, which completes or fails the attempt itself", async () => {
    vi.stubEnv("PUBLIC_CONVEX_URL", "https://legacy.convex.cloud");
    mutation.mockReset().mockResolvedValueOnce({ state: "new", channel: "email", recipient: "guest@example.net" });
    action.mockResolvedValueOnce({ ok: true });
    expect(await (await POST(request())).json()).toEqual({ ok: true, channel: "email" });
    expect(action).toHaveBeenCalledWith(expect.anything(), { requestId: "00000000-0000-4000-8000-000000000001" });
    expect(deliver).not.toHaveBeenCalled();
    expect(mutation).toHaveBeenCalledTimes(1);

    mutation.mockReset().mockResolvedValueOnce({ state: "new", channel: "email", recipient: "guest@example.net" });
    action.mockRejectedValueOnce(new Error("Email delivery could not be confirmed."));
    expect((await POST(request())).status).toBe(502);
    // The Convex transport owns the failure record; the route must not overwrite it.
    expect(mutation).toHaveBeenCalledTimes(1);
  });

  it("does not claim or deliver a reply when the backend is not configured", async () => {
    expect((await POST(request())).status).toBe(503);
    expect(mutation).not.toHaveBeenCalled();
    expect(deliver).not.toHaveBeenCalled();
  });

  it("forwards accountId to deliverAdminReply, handles idempotent replay without duplicate sends, and records partial failure", async () => {
    vi.stubEnv("PUBLIC_CONVEX_URL", "https://legacy.convex.cloud");

    mutation.mockReset()
      .mockResolvedValueOnce({ state: "new", channel: "facebook", recipient: "psid-1", accountId: "page-42" })
      .mockResolvedValueOnce(null);
    deliver.mockResolvedValueOnce({ partsSent: 1, providerMessageIds: ["mid.ok"] });
    const okRes = await POST(request());
    expect(okRes.status).toBe(200);
    expect(deliver).toHaveBeenCalledWith(expect.objectContaining({
      channel: "facebook",
      recipient: "psid-1",
      accountId: "page-42",
    }));
    // Provider ids go with the completion so later delivery statuses can find the reply.
    expect(mutation).toHaveBeenLastCalledWith(expect.anything(), { requestId: "00000000-0000-4000-8000-000000000001", providerMessageIds: ["mid.ok"] });

    // Idempotent replay of an already-sent requestId returns 200 with the channel and does not resend.
    deliver.mockReset();
    mutation.mockReset().mockResolvedValueOnce({ state: "sent", channel: "facebook", recipient: null, accountId: null });
    const replayRes = await POST(request());
    expect(replayRes.status).toBe(200);
    expect(await replayRes.json()).toEqual({ ok: true, channel: "facebook" });
    expect(deliver).not.toHaveBeenCalled();

    // Replay of a previously failed/uncertain requestId returns 409 and does not resend.
    mutation.mockReset().mockResolvedValueOnce({ state: "failed", channel: "instagram", recipient: null, accountId: null });
    const failedReplay = await POST(request());
    expect(failedReplay.status).toBe(409);
    expect(deliver).not.toHaveBeenCalled();

    // Partial send failure marks the attempt failed with the partial-delivery warning and returns 502.
    mutation.mockReset()
      .mockResolvedValueOnce({ state: "new", channel: "instagram", recipient: "ig-1", accountId: "ig-acct-1" })
      .mockResolvedValueOnce(null);
    deliver.mockRejectedValueOnce(new PartialReplyDeliveryError("instagram", 1, 2, undefined, ["mid.part1"]));
    const partialRes = await POST(request());
    expect(partialRes.status).toBe(502);
    expect(await partialRes.json()).toEqual({
      error: "Instagram accepted 1 of 2 message parts before failing. Check Instagram before resending.",
    });
    expect(mutation).toHaveBeenCalledTimes(2);
    expect(mutation).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({ providerMessageIds: ["mid.part1"] }));

    // Delivered, but the transcript completion failed: the failure record still gets the delivered ids.
    mutation.mockReset()
      .mockResolvedValueOnce({ state: "new", channel: "facebook", recipient: "psid-1", accountId: "page-42" })
      .mockRejectedValueOnce(new Error("network"))
      .mockResolvedValueOnce(null);
    deliver.mockResolvedValueOnce({ partsSent: 1, providerMessageIds: ["mid.delivered"] });
    const unconfirmed = await POST(request());
    expect(unconfirmed.status).toBe(502);
    expect(mutation).toHaveBeenCalledTimes(3);
    expect(mutation).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({
      error: "Channel accepted the reply; transcript confirmation failed. Check before resending.",
      providerMessageIds: ["mid.delivered"],
    }));
  });
});
