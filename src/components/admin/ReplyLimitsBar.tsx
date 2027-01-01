import { CHAT_CHANNEL_LABELS, CHAT_REPLY_LIMIT_DEFAULTS } from "convex/shared/siteSettings";

export type ReplyChannelKey = keyof typeof CHAT_CHANNEL_LABELS;

export const REPLY_CHANNEL_COLORS: Record<ReplyChannelKey, string> = {
  web: "var(--calendar-slate)",
  line: "var(--calendar-green)",
  whatsapp: "var(--calendar-teal)",
  facebook: "var(--calendar-blue)",
  instagram: "var(--calendar-pink)",
};

const CHANNEL_KEYS = Object.keys(CHAT_CHANNEL_LABELS) as ReplyChannelKey[];
const DEFAULT_TOTAL = CHANNEL_KEYS.reduce((sum, key) => sum + CHAT_REPLY_LIMIT_DEFAULTS[key], 0);

function toNonNegative(raw: string | undefined): number {
  const num = Number(raw);
  return Number.isFinite(num) && num > 0 ? num : 0;
}

export type ReplyLimitsBarData = {
  segments: { key: ReplyChannelKey; label: string; value: number; share: number; color: string }[];
  total: number;
  perChat: number;
  perChatPercent: number | null;
};

export function computeReplyLimitsBar(limits: Partial<Record<ReplyChannelKey | "perChat", string>>): ReplyLimitsBarData {
  const values = CHANNEL_KEYS.map((key) => ({
    key,
    label: CHAT_CHANNEL_LABELS[key],
    value: toNonNegative(limits[key]),
    color: REPLY_CHANNEL_COLORS[key],
  }));
  const total = values.reduce((sum, item) => sum + item.value, 0);
  const perChat = toNonNegative(limits.perChat);
  const segments = values.map((item) => ({
    ...item,
    share: total > 0 ? (item.value / total) * 100 : 0,
  }));
  const perChatPercent = total > 0 && perChat > 0 ? Math.min(100, (perChat / total) * 100) : null;
  return { segments, total, perChat, perChatPercent };
}

/**
 * Five-part stacked bar of hourly AI reply allowances across channels, with the combined total
 * at the end and a tick marking the per-chat hourly limit. Resizes live as numbers are typed.
 */
export function ReplyLimitsBar({ values, unsaved = false }: { values: Record<string, string>; unsaved?: boolean }) {
  const data = computeReplyLimitsBar({
    web: values["chatReplyLimits.web"],
    line: values["chatReplyLimits.line"],
    whatsapp: values["chatReplyLimits.whatsapp"],
    facebook: values["chatReplyLimits.facebook"],
    instagram: values["chatReplyLimits.instagram"],
    perChat: values["chatReplyLimits.perChat"],
  });
  const srLabel = `Reply limits: ${data.segments.map((s) => `${s.label} ${s.value.toLocaleString()}`).join(", ")}. Total ${data.total.toLocaleString()} guest messages per hour. Each chat ${data.perChat.toLocaleString()} per hour.`;

  return (
    <div className="grid min-w-0 gap-2">
      <div className="flex flex-wrap items-center gap-3">
        <div className="relative min-w-0 flex-1 py-1.5">
          <div
            role="img"
            aria-label={srLabel}
            className="flex h-3 w-full gap-0.5 overflow-hidden rounded-full bg-muted"
          >
            {data.total > 0 ? data.segments.map((seg) => (
              <span
                key={seg.key}
                data-slot="reply-limit-segment"
                data-channel={seg.key}
                className="block h-full min-w-0 rounded-full transition-[flex-grow] duration-150 motion-reduce:transition-none"
                style={{
                  flex: `${seg.value} 1 0`,
                  background: seg.color,
                  display: seg.value > 0 ? "block" : "none",
                }}
                title={`${seg.label}: ${seg.value.toLocaleString()}/hr`}
              />
            )) : null}
          </div>
          {data.perChatPercent !== null ? (
            <span
              aria-hidden
              data-slot="reply-limit-tick"
              className="pointer-events-none absolute top-0 bottom-0 w-0.5 -translate-x-1/2 rounded-full bg-foreground"
              style={{ left: `${Math.max(0.5, data.perChatPercent)}%` }}
              title={`Each chat: ${data.perChat.toLocaleString()}/hr`}
            />
          ) : null}
        </div>
        <output className="shrink-0 text-sm font-semibold tabular-nums text-foreground">
          {data.total.toLocaleString()}/hr
        </output>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 text-xs text-muted-foreground">
        <span className="inline-flex items-center gap-1.5">
          <span aria-hidden className="inline-block h-3 w-0.5 rounded-full bg-foreground" />
          Each chat {data.perChat.toLocaleString()}/hr
        </span>
        <span className="tabular-nums">
          {unsaved ? "Preview · " : ""}Default {DEFAULT_TOTAL.toLocaleString()}/hr
        </span>
      </div>
    </div>
  );
}
