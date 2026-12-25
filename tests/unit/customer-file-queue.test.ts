import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Id } from "convex/_generated/dataModel";
import type { UploadDeps } from "@/components/admin/customer-visit/files/upload";

// Photos waiting on a device (audit 3 and 4). Invented bytes only.
type Queue = typeof import("@/components/admin/customer-visit/files/queue");
const customerId = "c1" as Id<"customers">;
const photo = () => ({ customerId, takenAt: 1, prepared: { file: new Blob(["x"]), thumb: null }, purpose: { kind: "photo" as const, area: "massage" } });
let queue: Queue;
let online: boolean;
const begin = vi.fn<UploadDeps["begin"]>(async () => ({ ticket: "t" }));
const deps: UploadDeps = { getToken: async () => "token", begin };
const fetched = vi.fn(async () => { if (!online) throw new TypeError("offline"); return Response.json({ fileId: "f1" }); });
const settle = () => new Promise(resolve => setTimeout(resolve, 0));

beforeEach(async () => {
  vi.resetModules();
  begin.mockClear();
  fetched.mockClear();
  online = false;
  vi.stubGlobal("fetch", fetched);
  queue = await import("@/components/admin/customer-visit/files/queue");
  queue.claim("narin@example.com", deps);
});
afterEach(() => vi.unstubAllGlobals());

describe("the upload queue", () => {
  it("never sends a waiting photo once someone else is signed in", async () => {
    queue.enqueue("narin@example.com", deps, [photo()]);
    await settle();
    expect(queue.unsentCount()).toBe(1);
    expect(begin.mock.calls[0]![0]).toMatchObject({ takenBy: "narin@example.com" });
    online = true;
    queue.claim("ploy@example.com", deps);
    queue.retryWaiting("narin@example.com");
    await settle();
    expect(fetched).toHaveBeenCalledTimes(1);
    expect(queue.unsentCount()).toBe(0);
  });

  it("empties on request, and can send one again after any refusal", async () => {
    online = true;
    fetched.mockImplementationOnce(async () => Response.json({ error: "type" }, { status: 422 }));
    queue.enqueue("narin@example.com", deps, [photo()]);
    await settle();
    const [item] = queue.queued();
    expect(item).toMatchObject({ status: "refused" });
    queue.retry(item!.key);
    await settle();
    expect(queue.queued()).toEqual([]);
    online = false;
    queue.enqueue("narin@example.com", deps, [photo()]);
    await settle();
    queue.empty();
    expect(queue.unsentCount()).toBe(0);
  });
});

describe("what leaves the site about a file (audit nits)", () => {
  it("keeps file ids out of error reports", async () => {
    const { redactSecrets } = await import("@/lib/sentry-privacy");
    expect(redactSecrets("GET /api/customer-file/abc123?size=full")).toBe("GET /api/customer-file/[redacted]?size=full");
    expect(redactSecrets("/api/customer-file/upload")).toBe("/api/customer-file/upload");
  });

  it("passes on only known reasons for a refusal, with the private headers", async () => {
    const { readCustomerFile } = await import("@/lib/server/http/customer-file.server");
    vi.stubEnv("VITE_CONVEX_SITE_URL", "https://example.test");
    fetched.mockImplementationOnce(async () => Response.json({ error: "x", detail: "inside" }, { status: 400 }));
    const answer = await readCustomerFile(new Request("https://site.test/api/customer-file/a", { headers: { authorization: "Bearer t" } }), "a");
    expect([answer.status, await answer.json()]).toEqual([400, { error: "unavailable" }]);
    const unsigned = await readCustomerFile(new Request("https://site.test/api/customer-file/a"), "a");
    expect(unsigned.headers.get("content-security-policy")).toBe("default-src 'none'; sandbox");
    vi.unstubAllEnvs();
  });
});
