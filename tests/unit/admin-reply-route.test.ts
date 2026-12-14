import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { constructed, authenticated, mutation, action } = vi.hoisted(() => ({
  constructed: vi.fn(),
  authenticated: vi.fn(),
  mutation: vi.fn(),
  action: vi.fn(),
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
    mutation.mockResolvedValueOnce({ state: "new", channel: "web" });
    action.mockResolvedValue({ ok: true });
  });
  afterEach(() => vi.unstubAllEnvs());

  it("delivers and completes a reply when only the legacy URL used by the app is configured", async () => {
    vi.stubEnv("PUBLIC_CONVEX_URL", "https://legacy.convex.cloud");
    const response = await POST(request());
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true, channel: "web" });
    expect(constructed).toHaveBeenCalledWith("https://legacy.convex.cloud");
    expect(authenticated).toHaveBeenCalledWith("test-admin-token");
    expect(action).toHaveBeenCalledWith(expect.anything(), { requestId: "00000000-0000-4000-8000-000000000001" });
    expect(mutation).toHaveBeenCalledTimes(1);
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
    expect(action).not.toHaveBeenCalled();
  });

  it("hands channel replies to the Convex transport and relays its outcome without resending", async () => {
    vi.stubEnv("PUBLIC_CONVEX_URL", "https://legacy.convex.cloud");
    const requestId = "00000000-0000-4000-8000-000000000001";

    mutation.mockReset().mockResolvedValueOnce({ state: "new", channel: "facebook", recipient: "psid-1", accountId: "page-42" });
    action.mockReset().mockResolvedValueOnce({ ok: true });
    const okRes = await POST(request());
    expect(await okRes.json()).toEqual({ ok: true, channel: "facebook" });
    expect(action).toHaveBeenCalledWith(expect.anything(), { requestId });
    // Convex records the outcome and the provider ids; the route sends nothing itself.
    expect(mutation).toHaveBeenCalledTimes(1);

    mutation.mockReset().mockResolvedValueOnce({ state: "new", channel: "instagram", recipient: "ig-1", accountId: "ig-acct-1" });
    action.mockReset().mockResolvedValueOnce({ ok: true, parts: 2 });
    expect(await (await POST(request())).json()).toEqual({ ok: true, channel: "instagram", parts: 2 });

    // Idempotent replay of an already-sent requestId returns 200 and does not resend.
    action.mockReset();
    mutation.mockReset().mockResolvedValueOnce({ state: "sent", channel: "facebook", recipient: null, accountId: null });
    const replayRes = await POST(request());
    expect(replayRes.status).toBe(200);
    expect(await replayRes.json()).toEqual({ ok: true, channel: "facebook" });

    // Replay of a previously failed/uncertain requestId returns 409 and does not resend.
    mutation.mockReset().mockResolvedValueOnce({ state: "failed", channel: "instagram", recipient: null, accountId: null });
    expect((await POST(request())).status).toBe(409);
    expect(action).not.toHaveBeenCalled();

    // A reported failure (rejected, unconfirmed or partial) is shown as Convex worded and recorded it.
    const partial = "Instagram accepted 1 of 2 message parts before failing. Check Instagram before resending.";
    mutation.mockReset().mockResolvedValueOnce({ state: "new", channel: "instagram", recipient: "ig-1", accountId: "ig-acct-1" });
    action.mockReset().mockResolvedValueOnce({ ok: false, error: partial });
    const partialRes = await POST(request());
    expect(partialRes.status).toBe(502);
    expect(await partialRes.json()).toEqual({ error: partial });
    expect(mutation).toHaveBeenCalledTimes(1);

    // The action call itself failed: the route asks to close the attempt, which Convex refuses once its own send began.
    mutation.mockReset()
      .mockResolvedValueOnce({ state: "new", channel: "line", recipient: "U1", accountId: null })
      .mockRejectedValueOnce(new Error("No authorized channel delivery is in progress."));
    action.mockReset().mockRejectedValueOnce(new Error("[CONVEX A(messaging/adminReply:deliverChannel)] Server Error"));
    const lost = await POST(request());
    expect(lost.status).toBe(502);
    expect(await lost.json()).toEqual({ error: "Reply delivery could not be confirmed. Check the channel before resending." });
    expect(mutation).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({ requestId }));
  });
});
