// @vitest-environment happy-dom
import { afterEach, expect, it } from "vitest";
import { convexTest } from "convex-test";
import { api } from "convex/_generated/api";
import { createHarness } from "../../convex/testing/harness";
import { getBrowserChatMetadata } from "@/components/chat/session/useGuestSession";
import { getSafeChatReturnTo } from "@/lib/chat/navigation";
import { captureForBooking } from "@/lib/marketing/capture";
import { buildAdminChatMetadataPatch } from "../../convex/messaging/adminChatMetadata";

const SECRET = "s3cret-link-token";

afterEach(() => {
  window.history.replaceState(null, "", "/");
  Reflect.deleteProperty(document, "referrer");
  window.sessionStorage.clear();
});

it("sends chat metadata as a pathname or template and the referring origin only", () => {
  Object.defineProperty(document, "referrer", { value: `https://mail.example.com/u/0/${SECRET}?q=x`, configurable: true });
  window.history.replaceState(null, "", `/th/booking/pay?bookingId=b1&token=${SECRET}&mk=f9&coupon=X`);
  expect(getBrowserChatMetadata()).toMatchObject({ currentPath: "/booking/pay", referrer: "https://mail.example.com" });
  // The chat's own attribution never reads a secret page's address.
  expect(captureForBooking()).toBeUndefined();
  window.history.replaceState(null, "", `/chat?returnTo=${encodeURIComponent(`/trip/${SECRET}`)}`);
  expect(getBrowserChatMetadata().currentPath).toBe("/chat");
  expect(JSON.stringify(getBrowserChatMetadata())).not.toContain(SECRET);
});

it("ignores an older chat link's return to a secret-link page", () => {
  expect(getSafeChatReturnTo(`/booking/pay?bookingId=b1&token=${SECRET}`)).toBeNull();
  expect(getSafeChatReturnTo(`/th/trip/${SECRET}`)).toBeNull();
  expect(getSafeChatReturnTo("/rooms/pool-villa?tour=1")).toBe("/rooms/pool-villa?tour=1");
});

it("stores and indexes only sanitized metadata, whatever an older browser sends", async () => {
  const t = createHarness(convexTest);
  const session = await t.mutation(api.messaging.chat.createSession, {
    channel: "web",
    currentPath: `/chat?returnTo=%2Fbooking%2Fpay%3Ftoken%3D${SECRET}`,
    referrer: `https://shop.example/th/trip/${SECRET}?x=1`,
  });
  const created = await t.run((ctx) => ctx.db.get(session.sessionId));
  expect(created).toMatchObject({ currentPath: "/chat", referrer: "https://shop.example" });
  expect(JSON.stringify(created)).not.toContain(SECRET);

  await t.mutation(api.messaging.chat.touchSession, {
    ...session,
    currentPath: `/ja/booking/success?bookingId=b1&token=${SECRET}`,
    referrer: `https://shop.example/booking/pay?token=${SECRET}`,
  });
  const touched = await t.run((ctx) => ctx.db.get(session.sessionId));
  expect(touched).toMatchObject({ currentPath: "/booking/success", referrer: "https://shop.example" });
  expect(JSON.stringify(touched)).not.toContain(SECRET);
});

it("cleans an older row's stored page and referrer on the next heartbeat, in the row and its search text", async () => {
  const t = createHarness(convexTest);
  const session = await t.mutation(api.messaging.chat.createSession, { channel: "web", currentPath: "/chat" });
  // A row saved before the rule, with the full addresses an older browser sent.
  await t.run((ctx) => ctx.db.patch(session.sessionId, {
    currentPath: `/th/booking/pay?bookingId=b1&token=${SECRET}`,
    referrer: `https://shop.example/trip/${SECRET}?x=1`,
    adminSearchText: `stale ${SECRET}`,
  }));
  await t.mutation(api.messaging.chat.touchSession, { ...session, timeZone: "Asia/Bangkok" });
  const touched = await t.run((ctx) => ctx.db.get(session.sessionId));
  expect(touched).toMatchObject({ currentPath: "/booking/pay", referrer: "https://shop.example" });
  expect(JSON.stringify(touched)).not.toContain(SECRET);
});

it("rebuilds an older row's search text without its full addresses", () => {
  const patch = buildAdminChatMetadataPatch({
    createdAt: 1, currentPath: `/booking/success?token=${SECRET}`, referrer: `https://mail.example.com/${SECRET}`, visitorName: "Guest",
  });
  expect(patch.adminSearchText).toBe("guest /booking/success https://mail.example.com");
});
