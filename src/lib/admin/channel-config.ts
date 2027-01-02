export type ChannelKey = "line" | "facebook" | "instagram" | "whatsapp";

/** Webhook routes on the Convex HTTP site (see DEPLOYMENT.md); paste `<Convex site origin><path>` into each platform's console. */
export const CHANNEL_WEBHOOK_PATH: Record<ChannelKey, string> = {
  line: "/line/webhook",
  facebook: "/facebook/webhook",
  instagram: "/instagram/webhook",
  whatsapp: "/whatsapp/webhook",
};

export type ChannelConfigStatus = Record<ChannelKey, { configured: boolean; vars: Record<string, boolean> }>;

