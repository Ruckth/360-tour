import { guestLabel } from "./labels";

type AdminChatChannel = "web" | "whatsapp" | "line" | "facebook" | "instagram" | "email" | "sms";

type AdminChatLabelSession = {
  channel?: AdminChatChannel;
  visitorName?: string;
  visitorId?: string;
  channelRecipientId?: string;
  visitorEmail?: string;
  visitorContactHandle?: string;
};

function cleanValue(value?: string) {
  return value?.trim() || undefined;
}

// Raw channel IDs are never used as labels; they stay in the chat details for support.
export function adminChatVisitorLabel(session?: AdminChatLabelSession | null) {
  if (!session) return "Unknown";

  const channel = session.channel ?? "web";
  const name = cleanValue(session.visitorName);
  const looksLikeRoutingId = channel !== "web" && (name === session.visitorContactHandle || name === session.channelRecipientId || name === session.visitorId);
  return (
    (looksLikeRoutingId ? undefined : name) ??
    cleanValue(session.visitorEmail) ??
    // Web visitors type their own contact handle; other channels store the raw platform ID there.
    (channel === "web" ? cleanValue(session.visitorContactHandle) : undefined) ??
    guestLabel(channel)
  );
}
