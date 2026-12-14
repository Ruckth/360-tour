import { ConvexHttpClient } from "convex/browser";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { deliverAdminReply, PartialReplyDeliveryError } from "@/lib/admin/reply-delivery";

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
  let delivered = false;
  let deliveredIds: string[] = [];
  let staffChannel = false;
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
      staffChannel = true;
      await client.action(api.messaging.staffInbox.deliverReply, { requestId });
      return Response.json({ ok: true, channel: reply.channel });
    }
    const delivery = await deliverAdminReply({
      channel: reply.channel,
      recipient: reply.recipient,
      accountId: reply.accountId,
      content: content.trim(),
      requestId,
    });
    delivered = true;
    deliveredIds = delivery.providerMessageIds;
    await client.mutation(api.messaging.adminReply.complete, {
      requestId,
      ...(delivery.providerMessageIds.length ? { providerMessageIds: delivery.providerMessageIds } : {}),
    });
    return Response.json({
      ok: true,
      channel: reply.channel,
      ...(delivery && delivery.partsSent > 1 ? { parts: delivery.partsSent } : {}),
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unable to send reply";
    if (claimed && !staffChannel) {
      // Accepted ids still reach the record: the whole reply when only the completion failed, or a partial send's parts.
      const accepted = delivered ? deliveredIds : error instanceof PartialReplyDeliveryError ? error.providerMessageIds : [];
      await client.mutation(api.messaging.adminReply.fail, {
        requestId,
        error: delivered ? 'Channel accepted the reply; transcript confirmation failed. Check before resending.' : message,
        ...(accepted.length ? { providerMessageIds: accepted } : {}),
      }).catch(() => null);
    }
    return Response.json(
      {
        error: delivered
          ? "The channel accepted the reply, but the transcript did not update. Check before resending."
          : message,
      },
      { status: claimed ? 502 : 403 },
    );
  }
}
