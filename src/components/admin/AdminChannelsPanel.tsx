import { TechnicalDetails } from "@/components/admin/TechnicalDetails";
import { staffDateTime } from "@/shared/format/dates";
import { useMutation, useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import { RotateCw } from "lucide-react";
import { useState } from "react";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { InfoTip } from "@/components/ui/info-tip";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { errorText } from "@/shared/format/errors";
import { useStaffAccess } from "./staff-access";
import { cn } from "@/lib/utils";
import { StatusBadge } from "./StatusBadge";
import { sourceLabel } from "./labels";
import { statusMeta, TONES, type StatusMeta } from "./status-tones";
import { useChannelConfig, type ChannelConfig } from "./useChannelConfig";
import { Panel, PanelSpinner } from "./AdminSettingsPanel";

export function ChannelsPanel() {
  const health = useQuery(api.settings.settings.channelHealth, {});
  // Fixed at mount: "Receiving" means a message arrived in the last week, not just ever.
  const [now] = useState(() => Date.now());
  const server = useQuery(api.settings.settings.serverConfig, {});
  const config = useChannelConfig();
  const channelAi = useQuery(api.settings.settings.channelAi, {});

  return (
    <Panel title="Channels" description="Messages coming in from LINE, WhatsApp, Messenger and Instagram." grouped>
      <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-5">
        <Panel title="Messaging channels" description="Webhook activity from the last events received. Failure counts cover the last 24 hours and 7 days.">
          {config.state === "error" ? (
            <Alert variant="warning" className="mb-4 flex flex-wrap items-center gap-3 leading-relaxed">
              <div className="min-w-0 flex-1">
                <p>Couldn&apos;t check channel setup. Recent message activity is still shown.</p>
                <details className="mt-1 text-xs">
                  <summary className="min-h-11 cursor-pointer content-center rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">Technical details</summary>
                  <p className="break-words py-2 [overflow-wrap:anywhere]">{config.message}</p>
                </details>
              </div>
              <Button type="button" size="sm" variant="ghost" className="min-h-11" onClick={config.retry}>
                <RotateCw aria-hidden="true" className="size-4" />
                Retry
              </Button>
            </Alert>
          ) : <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
            <p role="status" className="text-xs text-muted-foreground">
              {config.state === "ready" ? `Setup checked ${formatTime(config.checkedAt)}` : "Checking channel setup…"}
            </p>
            <Button type="button" size="sm" variant="ghost" className="min-h-11" disabled={config.state === "loading"} onClick={config.retry}>
              <RotateCw aria-hidden className="size-4" />Check setup
            </Button>
          </div>}
          {health === undefined ? (
            <PanelSpinner label="Loading channel health" />
          ) : (
            <ul className="min-w-0 divide-y divide-border">
              {health.channels.map((channel) => {
                const env = config.state === "ready" ? config.channels[channel.channel] : null;
                const missing = env ? Object.entries(env.vars).filter(([, set]) => !set).map(([name]) => name) : [];
                return (
                  <li key={channel.channel} className="min-w-0 py-4 first:pt-0 last:pb-0">
                    <div className="flex min-w-0 flex-wrap items-center gap-2">
                      <h3 className="min-w-0 flex-auto text-[15px] font-medium text-foreground [overflow-wrap:break-word]">{sourceLabel(channel.channel)}</h3>
                      <StatusBadge {...channelHealthMeta(config, env?.configured, channel, now)} />
                    </div>
                    {missing.length ? (
                      <p className="mt-1 break-words text-xs text-muted-foreground [overflow-wrap:anywhere]">Missing: {missing.map(channelSetupLabel).join(", ")}</p>
                    ) : null}
                    <dl className="mt-3 grid min-w-0 grid-cols-2 gap-x-4 gap-y-2 text-sm sm:grid-cols-4">
                      <Stat label="Last message in" value={channel.lastEventAt ? formatTime(channel.lastEventAt) : "Never"} />
                      <Stat label="Last reply" value={channel.lastRepliedAt ? formatTime(channel.lastRepliedAt) : "Never"} />
                      <Stat label="Failed replies · 24 h" value={String(channel.failed24h)} alert={channel.failed24h > 0} />
                      <Stat
                        label="Failed replies · 7 d"
                        value={`${channel.failed7d}${channel.failedCapped ? "+" : ""}`}
                        warning={channel.failed7d > 0}
                      />
                    </dl>
                    {channelAi ? <WhoAnswers channel={channel.channel} ai={channelAi[channel.channel]} appReplies={server?.META_APP_ID} /> : null}
                    {channel.latestError ? (
                      <ChannelErrorBox at={channel.latestError.at} message={channel.latestError.message} />
                    ) : channel.failed24h > 0 || channel.failed7d > 0 ? (
                      <p className="mt-3 text-[13px] text-muted-foreground">{channel.failed7d}{channel.failedCapped ? "+" : ""} {channel.failed7d === 1 && !channel.failedCapped ? "reply" : "replies"} failed in the last 7 days</p>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          )}
        </Panel>

        <Panel title="Backend services" description="Setup for payments, email and the AI assistant. Secret values are never shown.">
          {server === undefined ? (
            <PanelSpinner label="Loading backend services" />
          ) : (
            <ul className="min-w-0 divide-y divide-border">
              {Object.entries(server).map(([name, set]) => (
                <li key={name} className="flex min-w-0 items-center justify-between gap-3 py-3 first:pt-0 last:pb-0">
                  <span className="min-w-0 break-words text-sm">{channelSetupLabel(name)}</span>
                  <StatusBadge tone={set ? "success" : "muted"} label={set ? "Set" : "Not set"} />
                </li>
              ))}
            </ul>
          )}
          {server === undefined ? null : (
            <TechnicalDetails>{Object.keys(server).map((name) => `${channelSetupLabel(name)}: ${name}`).join(" · ")}</TechnicalDetails>
          )}
        </Panel>
      </div>
    </Panel>
  );
}

/** Who answers a guest who writes on this app. Until the owner chooses: the AI where it has answered before, else staff. */
function WhoAnswers({ channel, ai, appReplies }: { channel: "line" | "whatsapp" | "facebook" | "instagram"; ai: boolean; appReplies?: boolean }) {
  const setChannelAi = useMutation(api.settings.settings.setChannelAi);
  const owner = useStaffAccess().capabilities.manageTeam;
  const [state, setState] = useState<{ saving: boolean; error?: string }>({ saving: false });
  const save = async (next: boolean) => {
    setState({ saving: true });
    try {
      await setChannelAi({ channel, ai: next });
      setState({ saving: false });
    } catch (error) {
      setState({ saving: false, error: errorText(error, "Not saved. Try again.") });
    }
  };
  // Behind the ⓘ: what this choice means for the people who have to answer.
  const notes = [
    owner ? null : "Only an owner can change this.",
    ai ? null : "Messages wait in Chats; nobody is alerted until notifications are started.",
    channel === "line" ? `Answer LINE guests from Chats: a reply typed in the LINE app ${ai ? "doesn't pause the AI and " : ""}isn't saved here.` : null,
    channel !== "line" && ai && appReplies === false ? "Replies typed in Meta's apps don't pause the AI until your Meta app is set up." : null,
  ].filter((note) => note !== null);
  return (
    <div className="mt-2 flex min-w-0 flex-col gap-1">
      <div className="flex min-w-0 flex-wrap items-center gap-1">
        <ToggleGroup variant="segmented" tone="subtle" className="min-w-0 flex-auto sm:w-72 sm:flex-none" aria-label={`Who answers on ${sourceLabel(channel)}`}
          value={ai ? "ai" : "staff"} disabled={!owner || state.saving} onValueChange={(value) => void save(value === "ai")}>
          <ToggleGroupItem value="ai" className="min-h-11">AI answers</ToggleGroupItem>
          <ToggleGroupItem value="staff" className="min-h-11">Staff only</ToggleGroupItem>
        </ToggleGroup>
        {notes.length ? <InfoTip label={`About who answers on ${sourceLabel(channel)}`}>{notes.join(" ")}</InfoTip> : null}
      </div>
      {state.error ? <p role="alert" className="break-words text-xs text-destructive">{state.error}</p> : null}
    </div>
  );
}

function Stat({ label, value, alert, warning }: { label: string; value: string; alert?: boolean; warning?: boolean }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className={cn("break-words font-medium", alert ? "text-destructive" : warning ? TONES.warning.text : "text-foreground")}>{value}</dd>
    </div>
  );
}

/** Human names for setup requirements; never expose credential values. */
function channelSetupLabel(name: string) {
  const services: Record<string, string> = {
    AI_GUEST_MODEL: "AI for guests", AI_STAFF_MODEL: "Ask AI", RESEND_API_KEY: "Email sending",
    EMAIL_FROM: "Sender address", OWNER_NOTIFICATION_EMAIL: "Staff notification address",
    STRIPE_SECRET_KEY: "Stripe payments", STRIPE_WEBHOOK_SECRET: "Stripe payment notifications",
    CONVEX_SERVER_SECRET: "Website connection", LINE_CHANNEL_SECRET: "LINE message verification",
    META_APP_ID: "Meta app replies pause the AI",
  };
  if (services[name]) return services[name];
  if (name.includes("SECRET")) return "Message verification";
  if (name.includes("VERIFY_TOKEN")) return "Webhook verification";
  if (name.includes("ACCESS_TOKEN")) return "Message sending";
  return name.toLowerCase().replaceAll("_", " ");
}

/** Channel status from the website env check plus recent webhook failures. */
const RECENT_EVENT_MS = 7 * 24 * 60 * 60 * 1000;

function channelHealthMeta(
  config: ChannelConfig,
  configured: boolean | undefined,
  channel: { failed24h: number; failed7d: number; lastEventAt?: number | null },
  now: number,
): StatusMeta {
  if (channel.failed24h > 0) return statusMeta("channelHealth", "failing");
  if (channel.failed7d > 0) return statusMeta("channelHealth", "warning");
  const recent = channel.lastEventAt != null && now - channel.lastEventAt <= RECENT_EVENT_MS;
  if (configured === undefined) {
    if (recent) return { tone: "success", label: "Receiving" };
    return { tone: "muted", label: config.state === "loading" ? "Checking…" : "Not checked" };
  }
  if (!configured) return statusMeta("channelHealth", "not_configured");
  if (!channel.lastEventAt) return { tone: "neutral", label: "No messages yet" };
  return recent ? { tone: "success", label: "Receiving" } : { tone: "neutral", label: "No recent messages" };
}

function splitChannelError(message: string): { summary: string; hasDetails: boolean } {
  const normalized = message.trim();
  const firstLine = normalized.split(/\r?\n/, 1)[0]?.trim() ?? normalized;
  const colonIndex = firstLine.indexOf(": ");
  const shouldFold = normalized.length > 80 || normalized.includes("\n") || (colonIndex > 0 && normalized.length - colonIndex > 24);
  if (!shouldFold) return { summary: normalized, hasDetails: false };
  if (colonIndex > 0 && colonIndex <= 72) {
    return { summary: firstLine.slice(0, colonIndex).trim(), hasDetails: true };
  }
  const clipped = firstLine.length > 80 ? `${firstLine.slice(0, 79).trimEnd()}…` : firstLine;
  return { summary: clipped, hasDetails: true };
}

function ChannelErrorBox({ at, message }: { at: number; message: string }) {
  const { summary, hasDetails } = splitChannelError(message);
  return (
    <div className="mt-3 rounded-md bg-muted/60 px-3 py-2 text-xs text-muted-foreground">
      <p className="break-words [overflow-wrap:anywhere]">
        <span className="font-semibold text-foreground">Latest error at {formatTime(at)}</span>
        {" · "}
        {summary}
      </p>
      {hasDetails ? (
        <details className="mt-1">
          <summary className="min-h-11 cursor-pointer content-center rounded font-medium text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
            Technical details
          </summary>
          <p className="break-words pb-1 pt-1 text-muted-foreground [overflow-wrap:anywhere]">{message}</p>
        </details>
      ) : null}
    </div>
  );
}

function formatTime(timestamp: number) {
  return staffDateTime(timestamp);
}
