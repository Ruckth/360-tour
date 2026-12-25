/** The app only makes the link and opens another app with the message: it never knows that anything was sent. */
const OPENED: Record<string, string> = { email: "Opened in email", sms: "Opened in text messages", line: "Opened in LINE", whatsapp: "Opened in WhatsApp", chat: "Opened in chat" };

/** One line of a paper's history. */
export const eventWords = (event: { kind: "printed" | "sent" | "stopped"; copy?: "original" | "copy"; channel?: string; to?: string }) =>
  event.kind === "printed" ? event.copy === "copy" ? "Copy printed" : "Printed"
    : event.kind === "stopped" ? "Link stopped" : event.channel === "copy" ? "Link copied" : event.channel === "qr" ? "Code shown"
      : `${OPENED[event.channel ?? ""] ?? "Link made"}${event.to ? `, to ${event.to}` : ""}`;
