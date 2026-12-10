import { afterEach, describe, expect, it, vi } from "vitest";
import { STALE_TEST_USER_MS, sweepStaleTestUsers, testUsers } from "../../scripts/e2e-clerk.mjs";

const issuer = "https://clerk-tests.example.test";
const env = {
  NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY:
    "pk_test_" + Buffer.from("clerk-tests.example.test$").toString("base64"),
  CLERK_SECRET_KEY: "sk_test_invented",
  CLERK_JWT_ISSUER_DOMAIN: issuer,
};

afterEach(() => vi.unstubAllGlobals());

type Listed = { id: string; createdAt: number; privateMetadata?: Record<string, unknown>; emailAddresses?: { emailAddress: string }[] };

function testTenant(listed: Listed[] = []) {
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ issuer })));
  const activeUsers = new Set<string>(["existing-human", ...listed.map((user) => user.id)]);
  const created: { id: string; email: string; runId: string }[] = [];
  const deleteUser = vi.fn(async (id: string) => {
    activeUsers.delete(id);
  });
  const createUser = vi.fn(async (options: {
    emailAddress: string[];
    privateMetadata: { architectureE2E: boolean; runId: string };
  }) => {
    const id = `created-${created.length}`;
    activeUsers.add(id);
    created.push({ id, email: options.emailAddress[0], runId: options.privateMetadata.runId });
    return { id };
  });
  const getUserList = vi.fn(async () => ({ data: listed.filter((user) => activeUsers.has(user.id)) }));
  const client = {
    users: { createUser, deleteUser, getUserList },
    jwtTemplates: {
      list: async () => ({ data: [{ name: "convex", claims: { aud: "convex" } }] }),
    },
  };
  return { client, activeUsers, created, createUser, deleteUser };
}

describe("Clerk test-user ownership", () => {
  it("isolates overlapping runs and deletes only each run's own accounts and sessions", async () => {
    const tenant = testTenant();
    const first = await testUsers(env, () => tenant.client);
    const second = await testUsers(env, () => tenant.client);
    expect(new Set(tenant.created.map((user) => user.email)).size).toBe(6);
    expect(new Set(tenant.created.map((user) => user.runId)).size).toBe(2);
    expect(tenant.created.every((user) => user.email.split("@")[0].length <= 64)).toBe(true);
    await first.cleanupSessions();
    expect([...tenant.activeUsers].sort()).toEqual([
      "existing-human", ...Object.values(second.users).map((user) => user.id),
    ].sort());
    await first.cleanupSessions();
    expect(tenant.deleteUser).toHaveBeenCalledTimes(3);
    await second.cleanupSessions();
    expect([...tenant.activeUsers]).toEqual(["existing-human"]);
  });

  it("creates only the requested roles", async () => {
    const tenant = testTenant();
    const run = await testUsers(env, () => tenant.client, ["owner"]);
    expect(Object.keys(run.users)).toEqual(["owner"]);
    expect(tenant.created).toHaveLength(1);
    await run.cleanupSessions();
  });

  it("cleans accounts already created when later provisioning fails", async () => {
    const tenant = testTenant();
    tenant.createUser.mockImplementationOnce(async () => {
      tenant.activeUsers.add("partial-run");
      return { id: "partial-run" };
    }).mockRejectedValueOnce(new Error("Provisioning refused"));
    await expect(testUsers(env, () => tenant.client)).rejects.toThrow("Provisioning refused");
    expect(tenant.deleteUser).toHaveBeenCalledExactlyOnceWith("partial-run");
    expect([...tenant.activeUsers]).toEqual(["existing-human"]);
  });

  it("sweeps run users left by cancelled runs, never live runs, humans or look-alikes", async () => {
    const now = Date.now();
    const old = now - STALE_TEST_USER_MS - 60_000;
    const runEmail = (role: string) => ({ emailAddress: `arch-e2e-${role}-${"a".repeat(32)}+clerk_test@example.com` });
    const tenant = testTenant([
      { id: "stale-owner", createdAt: old, privateMetadata: { architectureE2E: true }, emailAddresses: [runEmail("owner")] },
      { id: "stale-cashier", createdAt: old, privateMetadata: { architectureE2E: true }, emailAddresses: [runEmail("cashier")] },
      { id: "live-run", createdAt: now - 10 * 60_000, privateMetadata: { architectureE2E: true }, emailAddresses: [runEmail("owner")] },
      { id: "unmarked", createdAt: old, emailAddresses: [runEmail("owner")] },
      { id: "marked-human-email", createdAt: old, privateMetadata: { architectureE2E: true }, emailAddresses: [{ emailAddress: "arch-e2e-owner@resort.example" }] },
      { id: "marked-no-email", createdAt: old, privateMetadata: { architectureE2E: true }, emailAddresses: [] },
    ]);
    expect(await sweepStaleTestUsers(tenant.client, now)).toBe(2);
    expect(tenant.deleteUser.mock.calls.map(([id]) => id).sort()).toEqual(["stale-cashier", "stale-owner"]);
    expect([...tenant.activeUsers].sort()).toEqual(["existing-human", "live-run", "marked-human-email", "marked-no-email", "unmarked"]);
  });

  it("sweeps stale users before provisioning a run, so the tenant cap frees up", async () => {
    const old = Date.now() - STALE_TEST_USER_MS - 60_000;
    const tenant = testTenant([{ id: "stale-owner", createdAt: old, privateMetadata: { architectureE2E: true },
      emailAddresses: [{ emailAddress: `arch-e2e-owner-${"b".repeat(32)}+clerk_test@example.com` }] }]);
    const run = await testUsers(env, () => tenant.client);
    expect(tenant.deleteUser).toHaveBeenCalledExactlyOnceWith("stale-owner");
    expect(tenant.deleteUser.mock.invocationCallOrder[0]).toBeLessThan(tenant.createUser.mock.invocationCallOrder[0]);
    await run.cleanupSessions();
    expect([...tenant.activeUsers]).toEqual(["existing-human"]);
  });
});
