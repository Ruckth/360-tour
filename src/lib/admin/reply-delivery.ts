import { splitInstagramStaffReply } from "convex/shared/adminReply";
import { whatsappAddressFields } from "convex/shared/richMessages";

export type ReplyChannel = "web" | "line" | "facebook" | "whatsapp" | "instagram";

type ReplyDelivery = {
  channel: ReplyChannel;
  recipient: string | null;
  accountId?: string | null;
  content: string;
  requestId: string;
};

export type ReplyDeliveryResult = {
  partsSent: number;
};

export class PartialReplyDeliveryError extends Error {
  readonly channel: ReplyChannel;
  readonly acceptedParts: number;
  readonly totalParts: number;

  constructor(channel: ReplyChannel, acceptedParts: number, totalParts: number, detail?: string) {
    const base = `${channel} accepted ${acceptedParts} of ${totalParts} message parts before failing. Check ${channel} before resending.`;
    super(detail ? `${base} (${detail})` : base);
    this.name = "PartialReplyDeliveryError";
    this.channel = channel;
    this.acceptedParts = acceptedParts;
    this.totalParts = totalParts;
  }
}

function graphVersion(value?: string) {
  return value && /^v\d+\.\d+$/.test(value) ? value : "v25.0";
}

async function postProviderMessage(
  channel: Exclude<ReplyChannel, "web">,
  url: string,
  headers: Record<string, string>,
  body: object,
  send: typeof fetch,
) {
  const response = await send(url, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(15000),
  });
  if (!response.ok) {
    console.error("Admin channel reply rejected", {
      channel,
      status: response.status,
      body: (await response.text()).slice(0, 300),
    });
    throw new Error(`${channel} rejected the reply (${response.status})`);
  }
}

export async function deliverAdminReply(
  reply: ReplyDelivery,
  env: Readonly<Record<string, string | undefined>> = process.env,
  send: typeof fetch = fetch,
): Promise<ReplyDeliveryResult> {
  if (reply.channel === "web") return { partsSent: 0 };
  if (!reply.recipient) throw new Error("This chat has no channel recipient");

  const headers: Record<string, string> = { "content-type": "application/json" };

  if (reply.channel === "instagram") {
    const token = env.INSTAGRAM_ACCESS_TOKEN;
    if (!token) throw new Error("instagram replies are not configured");
    headers.authorization = `Bearer ${token}`;
    const url = `https://graph.instagram.com/${graphVersion(env.INSTAGRAM_GRAPH_API_VERSION)}/me/messages`;
    const parts = splitInstagramStaffReply(reply.content);
    let acceptedParts = 0;
    for (const part of parts) {
      try {
        await postProviderMessage(
          "instagram",
          url,
          headers,
          { recipient: { id: reply.recipient }, message: { text: part } },
          send,
        );
      } catch (error) {
        if (acceptedParts > 0) {
          throw new PartialReplyDeliveryError(
            "instagram",
            acceptedParts,
            parts.length,
            error instanceof Error ? error.message : undefined,
          );
        }
        throw error;
      }
      acceptedParts++;
    }
    return { partsSent: acceptedParts };
  }

  let url: string;
  let token: string | undefined;
  let body: object;

  switch (reply.channel) {
    case "line":
      url = "https://api.line.me/v2/bot/message/push";
      token = env.LINE_CHANNEL_ACCESS_TOKEN;
      headers["x-line-retry-key"] = reply.requestId;
      body = {
        to: reply.recipient,
        messages: [{ type: "text", text: reply.content }],
      };
      break;
    case "facebook":
      url = `https://graph.facebook.com/${graphVersion(env.FACEBOOK_GRAPH_API_VERSION)}/me/messages`;
      token = env.FACEBOOK_ACCESS_TOKEN;
      body = {
        messaging_type: "RESPONSE",
        recipient: { id: reply.recipient },
        message: { text: reply.content },
      };
      break;
    case "whatsapp": {
      token = env.WHATSAPP_ACCESS_TOKEN;
      const phoneNumberId = reply.accountId?.trim() || env.WHATSAPP_PHONE_NUMBER_ID?.trim();
      if (!phoneNumberId) throw new Error("WhatsApp phone number is not configured");
      url = `https://graph.facebook.com/${graphVersion(env.WHATSAPP_GRAPH_API_VERSION)}/${encodeURIComponent(phoneNumberId)}/messages`;
      body = {
        messaging_product: "whatsapp",
        recipient_type: "individual",
        ...whatsappAddressFields(reply.recipient),
        type: "text",
        text: { preview_url: true, body: reply.content },
      };
      break;
    }
  }

  if (!token) throw new Error(`${reply.channel} replies are not configured`);
  headers.authorization = `Bearer ${token}`;
  await postProviderMessage(reply.channel, url, headers, body, send);
  return { partsSent: 1 };
}
