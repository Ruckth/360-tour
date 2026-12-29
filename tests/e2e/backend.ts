import { existsSync, readFileSync } from "node:fs";
import { expect, type Page } from "@playwright/test";
import { clerk } from "@clerk/testing/playwright";
import { ConvexHttpClient } from "convex/browser";
import { api } from "../../convex/_generated/api";
import type { Id } from "../../convex/_generated/dataModel";

type E2ERole = "OWNER" | "CASHIER" | "NONSTAFF";

interface AdminAuthClient extends ConvexHttpClient {
  setAdminAuth(
    adminKey: string,
    actingAs?: {
      issuer: string;
      subject: string;
      email?: string;
      emailVerified?: boolean;
    },
  ): void;
}

export function localBackend() {
  const url = process.env.NEXT_PUBLIC_CONVEX_URL;
  if (!url || !["127.0.0.1", "localhost"].includes(new URL(url).hostname))
    throw new Error("Only checkout-local Convex is permitted");
  return new ConvexHttpClient(url);
}

function resolveRoleSubject(role: E2ERole): string | undefined {
  const fromEnv = process.env[`E2E_${role}_ID`] ?? process.env[`E2E_${role}_USER_ID`];
  if (fromEnv) return fromEnv;
  if (role !== "OWNER") return undefined;
  const statePath = process.env.E2E_OWNER_STATE;
  if (!statePath) return undefined;
  const metaPath = `${statePath}.meta.json`;
  if (!existsSync(metaPath)) return undefined;
  try {
    const parsed = JSON.parse(readFileSync(metaPath, "utf8")) as { subject?: unknown };
    return typeof parsed.subject === "string" && parsed.subject ? parsed.subject : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Direct localhost Convex client authenticated as a run-owned test role using the local
 * disposable backend's admin key. Returns null when E2E_CONVEX_ADMIN_KEY (or role identity)
 * is unavailable so callers fall back cleanly to the browser Clerk flow.
 */
export function localBackendAs(role: E2ERole = "OWNER"): ConvexHttpClient | null {
  const adminKey = process.env.E2E_CONVEX_ADMIN_KEY;
  const issuer = process.env.CLERK_JWT_ISSUER_DOMAIN?.replace(/\/$/, "");
  const email = process.env[`E2E_${role}_EMAIL`];
  const subject = resolveRoleSubject(role);
  if (!adminKey || !issuer || !email || !subject) return null;
  const client = localBackend() as AdminAuthClient;
  client.setAdminAuth(adminKey, { issuer, subject, email, emailVerified: true });
  return client;
}

async function hasOwnerSessionCookie(page: Page): Promise<boolean> {
  if (!process.env.E2E_OWNER_STATE) return false;
  const cookies = await page.context().cookies();
  return cookies.some(
    ({ name, value }) =>
      /^(__session|__client_uat)/.test(name) && value !== "" && value !== "0",
  );
}

async function waitForClerkLoaded(page: Page) {
  await page.waitForFunction(() => Boolean(window.Clerk?.loaded), {
    timeout: 15_000,
  });
}

/** Signs the browser page in as owner only if shared storageState is not already active. */
export async function ensureOwnerSignedIn(page: Page) {
  if (await hasOwnerSessionCookie(page)) {
    await waitForClerkLoaded(page);
    if (await page.evaluate(() => Boolean(window.Clerk?.session))) return;
  }
  await clerk.signIn({ page, emailAddress: process.env.E2E_OWNER_EMAIL! });
}

export async function signedInBackend(
  page: Page,
  role: E2ERole = "OWNER",
) {
  const reusedOwnerState = role === "OWNER" && (await hasOwnerSessionCookie(page));
  if (reusedOwnerState) {
    // Callers expect the page on the app origin (they read sessionStorage, for example).
    await page.goto("/admin/chats");
    const adminClient = localBackendAs("OWNER");
    if (adminClient) return adminClient;
    await waitForClerkLoaded(page);
    const hasSession = await page.evaluate(() => Boolean(window.Clerk?.session));
    if (!hasSession) {
      await clerk.signIn({ page, emailAddress: process.env.E2E_OWNER_EMAIL! });
    }
    const token = await page.evaluate(() =>
      window.Clerk.session!.getToken({ template: "convex" }),
    );
    expect(Boolean(token)).toBe(true);
    const client = localBackend();
    client.setAuth(token!);
    return client;
  }

  await page.goto("/admin/chats");
  await clerk.signIn({ page, emailAddress: process.env[`E2E_${role}_EMAIL`]! });
  const adminClient = localBackendAs(role);
  if (adminClient) return adminClient;
  const token = await page.evaluate(() =>
    window.Clerk.session!.getToken({ template: "convex" }),
  );
  expect(Boolean(token)).toBe(true);
  const client = localBackend();
  client.setAuth(token!);
  return client;
}

async function writeSeededTranscript(
  owner: ConvexHttpClient,
  page: Page,
  label: string,
  messages: { role: "user" | "assistant"; content: string }[],
) {
  const guest = localBackend();
  const credentials = await guest.mutation(api.messaging.chat.createSession, {
    channel: "web",
    visitorId: `e2e:${label}:${crypto.randomUUID()}`,
  });
  // A plain pause ends with the first staff reply, so every later seeded question started a real AI turn.
  // On a slow runner one was still going when the page opened, and it kept the message box disabled.
  await owner.mutation(api.messaging.adminChat.setKeepWithStaff, {
    sessionId: credentials.sessionId,
    keep: true,
  });
  for (const message of messages) {
    if (message.role === "user")
      await guest.mutation(api.messaging.chat.sendMessage, {
        ...credentials,
        content: message.content,
        clientMessageId: crypto.randomUUID(),
      });
    else {
      const requestId = crypto.randomUUID();
      await owner.mutation(api.messaging.adminReply.claim, {
        sessionId: credentials.sessionId,
        requestId,
        content: message.content,
      });
      await owner.mutation(api.messaging.adminReply.complete, { requestId });
    }
  }
  await owner.mutation(api.messaging.adminChat.setKeepWithStaff, {
    sessionId: credentials.sessionId,
    keep: false,
  });
  await owner.mutation(api.messaging.adminChat.setAiPaused, {
    sessionId: credentials.sessionId,
    paused: false,
  });
  const seeded = await guest.query(api.messaging.chat.getSession, credentials);
  if (seeded?.pendingReplyMessageId || seeded?.aiPaused)
    throw new Error("The seeded transcript must have no pending AI reply and leave the AI on");
  await page.addInitScript(({ sessionId, guestToken }) => {
    localStorage.setItem("sv_chat_session_id", sessionId);
    localStorage.setItem(`sv_chat_session_id:token:${sessionId}`, guestToken);
  }, credentials);
  return credentials.sessionId;
}

/** Actual persisted web transcript; staff replies stay on the web channel and never send externally. */
export async function seedTranscript(
  page: Page,
  label: string,
  messages: { role: "user" | "assistant"; content: string }[],
) {
  const adminOwner = localBackendAs("OWNER");
  if (adminOwner) {
    return writeSeededTranscript(adminOwner, page, label, messages);
  }

  const statePath = process.env.E2E_OWNER_STATE;
  const useSharedState = Boolean(statePath && existsSync(statePath));
  const ownerContext = await page
    .context()
    .browser()!
    .newContext(useSharedState ? { storageState: statePath } : undefined);
  const ownerPage = await ownerContext.newPage();
  let clerkSessionId: string | undefined;
  try {
    const owner = await signedInBackend(ownerPage);
    if (!useSharedState) {
      clerkSessionId = await ownerPage.evaluate(() => window.Clerk.session?.id);
    }
    return await writeSeededTranscript(owner, page, label, messages);
  } finally {
    try {
      if (clerkSessionId) {
        if (!process.env.CLERK_SECRET_KEY?.startsWith("sk_test_"))
          throw new Error("Only test-tenant session cleanup is permitted");
        const { clerkClient } = await import("@clerk/tanstack-react-start/server");
        await clerkClient({
          secretKey: process.env.CLERK_SECRET_KEY,
        }).sessions.revokeSession(clerkSessionId);
      }
    } finally {
      await ownerContext.close();
    }
  }
}

export async function serverTranscript(page: Page) {
  const credentials = await storedGuestCredentials(page);
  return localBackend().query(api.messaging.chat.getMessages, credentials);
}

async function storedGuestCredentials(page: Page) {
  const credentials = await page.evaluate(() => {
    const sessionId = localStorage.getItem("sv_chat_session_id")!;
    return {
      sessionId,
      guestToken: localStorage.getItem(
        `sv_chat_session_id:token:${sessionId}`,
      )!,
    };
  });
  return {
    ...credentials,
    sessionId: credentials.sessionId as Id<"conversations">,
  };
}

/** Wait for persisted impressions so follow-up checks cannot accidentally pass on untracked fallback chips. */
export async function expectInitialSuggestionsTracked(page: Page) {
  await page.waitForFunction(() => {
    const id = localStorage.getItem("sv_chat_session_id");
    return id && localStorage.getItem(`sv_chat_session_id:token:${id}`);
  });
  const credentials = await storedGuestCredentials(page);
  for (const batch of [["availability", "totalPrice", "tour", "spa", "times"], ["directions"]] as const) {
    await expect.poll(() => localBackend().query(api.messaging.chatSuggestions.nextForSession, {
      ...credentials, candidateSuggestionIds: [...batch], limit: 5,
    })).toEqual([]);
  }
}

export async function expectServerReplies(page: Page, count: number) {
  await expect
    .poll(
      async () =>
        (await serverTranscript(page)).filter((row) => row.role === "assistant")
          .length,
    )
    .toBe(count);
  const replies = (await serverTranscript(page)).filter(
    (row) => row.role === "assistant",
  );
  // The chat renders each line of a reply on its own, and a map's address as its site's name.
  const lines = replies.flatMap((reply) => reply.content.replace(/https:\/\/www\.google\.com\/maps\/search\/\S+/g, "google.com/maps").split("\n"));
  for (const line of lines.filter(Boolean))
    await expect(
      page.getByTestId("chat-messages").getByText(line, { exact: true }).first(),
    ).toBeVisible();
}
