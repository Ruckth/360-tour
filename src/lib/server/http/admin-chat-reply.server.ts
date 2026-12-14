import { ConvexHttpClient } from "convex/browser";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { errorText } from "@/shared/format/errors";

const MAX_REPLY_LENGTH = 1000;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function sendAdminReply(request: Request) {
  const authorization = request.headers.get("authorization");
  const token = authorization?.startsWith("Bearer ")
    ? authorization.slice("Bearer ".length).trim()
    : "";
  if (!token) {
    return Response.json({ error: "Admin sign-in is required" }, { status: 401 });
  }

  let payload: unknown;
  try {
    payload = await request.json();
  } catch {
    return Response.json({ error: "Invalid reply request" }, { status: 400 });
  }
  if (!payload || typeof payload !== "object") {
    return Response.json({ error: "Invalid reply request" }, { status: 400 });
  }
  const { sessionId, requestId, content, replyToMessageId } = payload as Record<string, unknown>;
  if (
    typeof sessionId !== "string" ||
    typeof requestId !== "string" ||
    !UUID_PATTERN.test(requestId) ||
    typeof content !== "string" ||
    (replyToMessageId !== undefined && typeof replyToMessageId !== "string") ||
    content.trim().length < 1 ||
    content.trim().length > MAX_REPLY_LENGTH
  ) {
    return Response.json(
      { error: `Reply must be between 1 and ${MAX_REPLY_LENGTH} characters` },
      { status: 400 },
    );
  }

  const convexUrl = process.env.NEXT_PUBLIC_CONVEX_URL ?? process.env.PUBLIC_CONVEX_URL;
  if (!convexUrl) {
    return Response.json({ error: "Chat service is unavailable" }, { status: 503 });
  }
  const client = new ConvexHttpClient(convexUrl);
  client.setAuth(token);

  let claimed = false;
  let transportOwned = false;
  try {
    const reply = await client.mutation(api.messaging.adminReply.claim, {
      sessionId: sessionId as Id<"conversations">,
      requestId,
      content,
      ...(typeof replyToMessageId === 'string' ? { replyToMessageId: replyToMessageId as Id<'messages'> } : {}),
    });
    if (reply.state === "sent") return Response.json({ ok: true, channel: reply.channel });
    if (reply.state !== "new") {
      return Response.json(
        { error: "This reply was already attempted. Check the transcript before sending again." },
        { status: 409 },
      );
    }
    claimed = true;
    if (reply.channel === "email" || reply.channel === "sms") {
      // Staff-owned channels send from Convex (Convex env holds the provider keys) and complete or fail the attempt there.
      transportOwned = true;
      await client.action(api.messaging.staffInbox.deliverReply, { requestId });
      return Response.json({ ok: true, channel: reply.channel });
    }
    // Web, LINE and Meta replies also send from Convex, which records the outcome and any accepted provider ids.
    const delivery = await client.action(api.messaging.adminReply.deliverChannel, { requestId });
    if (!delivery.ok) return Response.json({ error: delivery.error }, { status: 502 });
    return Response.json({ ok: true, channel: reply.channel, ...(delivery.parts ? { parts: delivery.parts } : {}) });
  } catch (error) {
    // The action may not have started the send (e.g. it never ran): this closes the attempt now, and Convex
    // refuses it once its own transport started. Otherwise the 90 s expiry closes it as unconfirmed.
    if (claimed && !transportOwned) {
      await client.mutation(api.messaging.adminReply.fail, {
        requestId,
        error: "Reply delivery could not be confirmed. Check the channel before resending.",
      }).catch(() => null);
    }
    return Response.json(
      { error: errorText(error, claimed ? "Reply delivery could not be confirmed. Check the channel before resending." : "Unable to send reply") },
      { status: claimed ? 502 : 403 },
    );
  }
}
