import { splitInstagramStaffReply } from "convex/shared/adminReply";
import { whatsappAddressFields } from "convex/shared/richMessages";
import { channelDisplayName, resolveLineAccount, resolveMetaAccount, resolveWhatsAppAccount } from "convex/shared/socialAccounts";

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
  /** Meta message ids (mid / wamid) for delivery statuses; empty for LINE and Web. */
  providerMessageIds: string[];
};

export class PartialReplyDeliveryError extends Error {
  readonly channel: ReplyChannel;
  readonly acceptedParts: number;
  readonly totalParts: number;
  readonly providerMessageIds: string[];

  constructor(channel: ReplyChannel, acceptedParts: number, totalParts: number, detail?: string, providerMessageIds: string[] = []) {
    const label = channelDisplayName(channel);
    const base = `${label} accepted ${acceptedParts} of ${totalParts} message parts before failing. Check ${label} before resending.`;
    super(detail ? `${base} (${detail})` : base);
    this.name = "PartialReplyDeliveryError";
    this.channel = channel;
    this.acceptedParts = acceptedParts;
    this.totalParts = totalParts;
    this.providerMessageIds = providerMessageIds;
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
): Promise<string | undefined> {
  const label = channelDisplayName(channel);
  let response: Response;
  try {
    response = await send(url, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(15000),
    });
  } catch {
    throw new Error(`${label} delivery could not be confirmed. Check ${label} before resending.`);
  }
  if (!response.ok) {
    console.error("Admin channel reply rejected", {
      channel,
      status: response.status,
      body: (await response.text()).slice(0, 300),
    });
    if (response.status >= 500) {
      throw new Error(`${label} did not confirm delivery (${response.status}). Check ${label} before resending.`);
    }
    throw new Error(`${label} rejected the reply (${response.status})`);
  }
  if (channel === "line") return undefined;
  try {
    const sent: { message_id?: unknown; messages?: { id?: unknown }[] } = await response.json();
    const id = sent.message_id ?? sent.messages?.[0]?.id;
    return typeof id === "string" && id ? id : undefined;
  } catch {
    return undefined;
  }
}

export async function deliverAdminReply(
  reply: ReplyDelivery,
  env: Readonly<Record<string, string | undefined>> = process.env,
  send: typeof fetch = fetch,
): Promise<ReplyDeliveryResult> {
  if (reply.channel === "web") return { partsSent: 0, providerMessageIds: [] };
  if (!reply.recipient) throw new Error("This chat has no channel recipient");

  const headers: Record<string, string> = { "content-type": "application/json" };

  if (reply.channel === "instagram") {
    const account = resolveMetaAccount("instagram", reply.accountId, env);
    if (!account.ok) throw new Error(account.reason);
    headers.authorization = `Bearer ${account.token}`;
    const url = `https://graph.instagram.com/${graphVersion(env.INSTAGRAM_GRAPH_API_VERSION)}/${account.pathId}/messages`;
    const parts = splitInstagramStaffReply(reply.content);
    let acceptedParts = 0;
    const providerMessageIds: string[] = [];
    for (const part of parts) {
      let id: string | undefined;
      try {
        id = await postProviderMessage(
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
            providerMessageIds,
          );
        }
        throw error;
      }
      acceptedParts++;
      if (id) providerMessageIds.push(id);
    }
    return { partsSent: acceptedParts, providerMessageIds };
  }

  let url: string;
  let token: string | undefined;
  let body: object;

  switch (reply.channel) {
    case "line": {
      const account = resolveLineAccount(reply.accountId, env);
      if (!account.ok) throw new Error(account.reason);
      url = "https://api.line.me/v2/bot/message/push";
      token = account.token;
      headers["x-line-retry-key"] = reply.requestId;
      body = {
        to: reply.recipient,
        messages: [{ type: "text", text: reply.content }],
      };
      break;
    }
    case "facebook": {
      const account = resolveMetaAccount("facebook", reply.accountId, env);
      if (!account.ok) throw new Error(account.reason);
      url = `https://graph.facebook.com/${graphVersion(env.FACEBOOK_GRAPH_API_VERSION)}/${account.pathId}/messages`;
      token = account.token;
      body = {
        messaging_type: "RESPONSE",
        recipient: { id: reply.recipient },
        message: { text: reply.content },
      };
      break;
    }
    case "whatsapp": {
      const account = resolveWhatsAppAccount(reply.accountId, env);
      if (!account.ok) throw new Error(account.reason);
      token = account.token;
      url = `https://graph.facebook.com/${graphVersion(env.WHATSAPP_GRAPH_API_VERSION)}/${account.pathId}/messages`;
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

  headers.authorization = `Bearer ${token}`;
  const id = await postProviderMessage(reply.channel, url, headers, body, send);
  return { partsSent: 1, providerMessageIds: id ? [id] : [] };
}
