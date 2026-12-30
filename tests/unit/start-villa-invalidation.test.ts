import { beforeEach, expect, it, vi } from "vitest";
import { acceptsInvalidation, handleVillaInvalidation } from "@/start-app/villa-invalidation.server";

const secret = "isolated-test-villa-cache-signing-secret";
const clear = vi.fn<Parameters<typeof handleVillaInvalidation>[3]>().mockResolvedValue({ status: "confirmed" });
beforeEach(() => clear.mockClear());

function request(body: string, authorization?: string, contentType = "application/json") {
  return new Request("https://preview.invalid/api/internal/villa-cache", {
    method: "POST",
    body,
    headers: { "content-type": contentType, ...(authorization && { authorization }) },
  });
}

it("requires configured server authentication before reading or expiring slugs", async () => {
  const expire = vi.fn<(slug: string) => Promise<{ status: "confirmed" | "unconfirmed" | "local" }>>().mockResolvedValue({ status: "confirmed" });
  const disabled = request("not-json", "Bearer " + secret);
  const unauthorized = request("not-json", "Bearer invalid");
  expect((await handleVillaInvalidation(disabled, undefined, expire, clear)).status).toBe(404);
  expect((await handleVillaInvalidation(unauthorized, secret, expire, clear)).status).toBe(401);
  expect(unauthorized.bodyUsed).toBe(false);
  expect(expire).not.toHaveBeenCalled();
  expect(clear).not.toHaveBeenCalled();
});

it("expires only valid, unique slugs and never caches the response", async () => {
  const expire = vi.fn<(slug: string) => Promise<{ status: "confirmed" | "unconfirmed" | "local" }>>().mockResolvedValue({ status: "confirmed" });
  for (const body of ["not-json", '{"slugs":[]}', '{"services":false}', '{"services":"true"}', '{"slugs":["../admin"]}', '{"slugs":["a","b","c"]}']) {
    expect((await handleVillaInvalidation(request(body, "Bearer " + secret), secret, expire, clear)).status).toBe(400);
  }
  expect((await handleVillaInvalidation(request("{}", "Bearer " + secret, "text/plain"), secret, expire, clear)).status).toBe(415);
  expect(expire).not.toHaveBeenCalled();
  const response = await handleVillaInvalidation(request('{"slugs":["villa-old","villa-new"]}', "Bearer " + secret), secret, expire, clear);
  expect(response.status).toBe(204);
  expect(response.headers.get("Cache-Control")).toBe("no-store");
  expect(expire.mock.calls).toEqual([["villa-old"], ["villa-new"]]);
  expect(clear.mock.calls).toEqual([["villas"]]);
  // The new villa data must be readable before a page is made again.
  expect(clear.mock.invocationCallOrder[0]).toBeGreaterThan(expire.mock.invocationCallOrder[1]!);
});

it("acknowledges only confirmed shared invalidation and labels process-only scope", async () => {
  const body = '{"slugs":["villa-old","villa-new"]}';
  const unconfirmed = vi.fn().mockResolvedValueOnce({ status: "confirmed" }).mockResolvedValueOnce({ status: "unconfirmed" });
  const failed = await handleVillaInvalidation(request(body, "Bearer " + secret), secret, unconfirmed, clear);
  expect(failed.status).toBe(503);
  expect(failed.headers.get("Retry-After")).toBe("1");
  expect(clear).not.toHaveBeenCalled();
  const local = await handleVillaInvalidation(request(body, "Bearer " + secret), secret, vi.fn().mockResolvedValue({ status: "local" }), clear);
  expect(local.status).toBe(204);
  expect(local.headers.get("X-Villa-Cache-Scope")).toBe("process");
});

it("clears the service pages, and asks for a retry until the pages are confirmed gone", async () => {
  const expire = vi.fn<(slug: string) => Promise<{ status: "confirmed" }>>().mockResolvedValue({ status: "confirmed" });
  const call = (body: string) => handleVillaInvalidation(request(body, "Bearer " + secret), secret, expire, clear);
  expect((await call('{"services":true}')).status).toBe(204);
  expect(clear.mock.calls).toEqual([["services"]]);
  expect(expire).not.toHaveBeenCalled();
  for (const body of ['{"services":true}', '{"slugs":["pool-villa"]}']) {
    clear.mockResolvedValueOnce({ status: "unconfirmed" });
    expect((await call(body)).status, body).toBe(503);
  }
});

it("clears every kind of shared page after the contacts change, since each one shows them", async () => {
  const expire = vi.fn<(slug: string) => Promise<{ status: "confirmed" }>>().mockResolvedValue({ status: "confirmed" });
  const call = () => handleVillaInvalidation(request('{"contacts":true}', "Bearer " + secret), secret, expire, clear);
  expect((await call()).status).toBe(204);
  expect(clear.mock.calls).toEqual([["static"], ["villas"], ["services"], ["settings"]]);
  expect(expire).not.toHaveBeenCalled();
  clear.mockResolvedValueOnce({ status: "unconfirmed" });
  expect((await call()).status).toBe(503);
});

it("counts a deployment as clearable only with a usable secret", () => {
  expect(acceptsInvalidation({ START_VILLA_INVALIDATION_SECRET: secret })).toBe(true);
  for (const value of [undefined, "", "short"]) expect(acceptsInvalidation({ START_VILLA_INVALIDATION_SECRET: value })).toBe(false);
});
