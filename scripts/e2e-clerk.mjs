import { randomUUID } from "node:crypto";
import { clerkClient as createClerkClient } from "@clerk/tanstack-react-start/server";

/**
 * @typedef {{id: string, createdAt: number, privateMetadata?: Record<string, unknown>, emailAddresses?: {emailAddress: string}[]}} ListedTestUser
 * @typedef {{users: {createUser: (options: {emailAddress: string[], skipPasswordRequirement: boolean, skipLegalChecks: boolean, privateMetadata: {architectureE2E: boolean, runId: string}}) => Promise<{id: string}>, deleteUser: (id: string) => Promise<unknown>, getUserList: (options: {query: string, limit: number}) => Promise<{data: ListedTestUser[]}>}, jwtTemplates: {list: () => Promise<{data: {name: string, claims: {aud?: unknown}}[]}>}}} TestClerkClient
 */

/** Far longer than any CI or local E2E run, so a sweep never touches a run that is still going. */
export const STALE_TEST_USER_MS = 6 * 60 * 60 * 1000;
const RUN_USER_EMAIL = /^arch-e2e-(?:owner|cashier|nonstaff)-[0-9a-f]{32}\+clerk_test@example\.com$/;

/**
 * A run that is cancelled (CI cancels superseded runs) never reaches cleanupSessions, and the
 * test tenant's 100-user cap then refuses new users with "Forbidden". Delete only accounts this
 * script created: marked architectureE2E, with a run-user email, and older than any live run.
 * @param {TestClerkClient} clerk
 */
export async function sweepStaleTestUsers(clerk, now = Date.now()) {
  const { data } = await clerk.users.getUserList({ query: "arch-e2e-", limit: 500 });
  const stale = data.filter((user) =>
    user.privateMetadata?.architectureE2E === true &&
    now - user.createdAt > STALE_TEST_USER_MS &&
    (user.emailAddresses?.length ?? 0) > 0 &&
    user.emailAddresses?.every(({ emailAddress }) => RUN_USER_EMAIL.test(emailAddress)));
  let deleted = 0;
  for (const user of stale) {
    try {
      await clerk.users.deleteUser(user.id);
      deleted += 1;
    } catch {
      // Another run may have swept it first; the cap check below still fails loudly if needed.
    }
  }
  return deleted;
}
/**
 * Dedicated users in a test tenant only. No email, invitation, session impersonation or owner reuse.
 * @param {Record<string, string | undefined>} env
 * @param {(options: {secretKey: string, publishableKey: string}) => TestClerkClient} createClient
 * @param {{ includeManager?: boolean }} options
 */
export async function testUsers(env, createClient = createClerkClient, { includeManager = false } = {}) {
  if (
    !env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY?.startsWith("pk_test_") ||
    !env.CLERK_SECRET_KEY?.startsWith("sk_test_") ||
    !env.CLERK_JWT_ISSUER_DOMAIN
  ) {
    throw new Error(
      "E2E requires Clerk test-tenant publishable and secret keys",
    );
  }
  const host = Buffer.from(
    env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY.slice(8),
    "base64",
  )
    .toString()
    .replace(/\$$/, "");
  if (new URL(env.CLERK_JWT_ISSUER_DOMAIN).host !== host)
    throw new Error("Clerk test issuer and publishable key must match");
  const discovery = await fetch(
    new URL("/.well-known/openid-configuration", env.CLERK_JWT_ISSUER_DOMAIN),
  );
  if (
    !discovery.ok ||
    (await discovery.json()).issuer.replace(/\/$/, "") !==
      env.CLERK_JWT_ISSUER_DOMAIN.replace(/\/$/, "")
  )
    throw new Error(
      "Clerk test issuer must be active and match OIDC discovery",
    );
  const clerk = createClient({
    secretKey: env.CLERK_SECRET_KEY,
    publishableKey: env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY,
  });
  const templates = await clerk.jwtTemplates.list();
  if (
    !templates.data.some(
      (template) =>
        template.name === "convex" && template.claims.aud === "convex",
    )
  )
    throw new Error(
      "Test tenant requires its convex JWT template (audience convex)",
    );
  const swept = await sweepStaleTestUsers(clerk);
  if (swept) console.log(`Removed ${swept} stale E2E Clerk test users left by cancelled runs`);
  const runId = randomUUID();
  /** @type {Record<string, {email: string, id: string}>} */
  const users = {};
  /** @type {Set<string>} */
  const ownedUsers = new Set();
  async function cleanupSessions() {
    let failures = 0;
    for (const id of ownedUsers) {
      try {
        // Deleting this invocation's user also revokes its sessions. Shared users are never read.
        await clerk.users.deleteUser(id);
        ownedUsers.delete(id);
      } catch {
        failures += 1;
      }
    }
    if (failures)
      throw new Error(`Failed to remove ${failures} run-owned Clerk test users`);
  }
  try {
    const roles = ["owner", "cashier", "nonstaff"];
    if (includeManager) roles.push("manager");
    for (const role of roles) {
      const email = `arch-e2e-${role}-${runId.replaceAll("-", "")}+clerk_test@example.com`;
      const user = await clerk.users.createUser({
        emailAddress: [email],
        skipPasswordRequirement: true,
        skipLegalChecks: true,
        privateMetadata: { architectureE2E: true, runId },
      });
      ownedUsers.add(user.id);
      users[role] = { email, id: user.id };
    }
  } catch (error) {
    await cleanupSessions();
    throw error;
  }
  return {
    users,
    cleanupSessions,
  };
}
