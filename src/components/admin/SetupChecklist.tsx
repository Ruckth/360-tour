import type { AppHref } from "@/platform/href";
import { useAction } from "convex/react";
import { api } from "convex/_generated/api";
import { CheckCircle2, Circle, Copy } from "lucide-react";
import Link from "@/platform/link";
import { useState } from "react";
import { Button, ButtonLink } from "@/components/ui/button";
import { Disclosure } from "@/components/ui/disclosure";
import { Spinner } from "@/components/ui/spinner";
import { CHANNEL_WEBHOOK_PATH, type ChannelKey } from "@/lib/admin/channel-config";
import { errorText } from "@/shared/format/errors";
import { cn } from "@/lib/utils";
import { sourceLabel } from "./labels";
import { TONES } from "./status-tones";
import { useChannelConfig } from "./useChannelConfig";
import { useKeptQuery } from "@/shared/convex/kept-queries";

type Item = {
  id: string;
  label: string;
  done: boolean;
  /** What to do when not done (or extra context when done). */
  detail?: string;
  href: AppHref;
  linkLabel: string;
  copy?: { label: string; value: string };
  testEmail?: boolean;
};

const CONVEX_SITE =
  process.env.NEXT_PUBLIC_CONVEX_SITE_URL || process.env.NEXT_PUBLIC_CONVEX_URL?.replace(/\.convex\.cloud$/, ".convex.site");

const META_APPS = ["whatsapp", "facebook", "instagram"] as const;

/** Setup items computed from existing data: Convex env and records, plus the website's channel env vars. */
function useSetupChecklist(): { items: Item[]; loading: boolean } {
  const facts = useKeptQuery(api.settings.settings.setupChecklist, {});
  const switches = useKeptQuery(api.settings.guestPayments.publicSwitches, {});
  const config = useChannelConfig();
  if (!facts) return { items: [], loading: true };

  const channelItems = (Object.keys(CHANNEL_WEBHOOK_PATH) as ChannelKey[]).map((channel): Item => {
    const env = config.state === "ready" ? config.channels[channel] : null;
    const missing = env ? Object.entries(env.vars).filter(([, set]) => !set).map(([name]) => name) : [];
    const replied = facts.channelsReplied[channel];
    return {
      id: `channel-${channel}`,
      label: `${sourceLabel(channel)} connected`,
      done: Boolean(env?.configured) && replied,
      detail:
        config.state === "loading"
          ? "Checking the website configuration…"
          : config.state === "error"
            ? `Could not check the website configuration: ${config.message}`
            : missing.length
              ? `Set ${missing.join(", ")} in Convex, then paste the webhook URL into the ${sourceLabel(channel)} console.`
              : replied
                ? undefined
                : facts.channelsAi[channel]
                  ? "Configured. Send a test message to confirm the AI replies."
                  : "Configured. Send a test message to confirm it arrives in Chats.",
      href: "/admin/settings?tab=channels",
      linkLabel: "Channel health",
      copy: CONVEX_SITE ? { label: "Webhook URL", value: `${CONVEX_SITE}${CHANNEL_WEBHOOK_PATH[channel]}` } : undefined,
    };
  });

  const items: Item[] = [
    {
      id: "admins",
      label: "Admin sign-in (Clerk and owner grant)",
      done: true,
      href: "/admin/settings?tab=team",
      linkLabel: "Team",
    },
    {
      id: "profile",
      label: "Business profile saved",
      done: facts.profileSaved,
      detail: "Save your business name, contact details and check-in times.",
      href: "/admin/settings",
      linkLabel: "Business",
    },
    // The facts guests read under Book and on villa pages.
    {
      id: "cancellation",
      label: "Your own cancellation policy",
      done: facts.ownCancellationPolicy,
      detail: "Guests see no cancellation rule under Book until you write yours.",
      href: "/admin/settings",
      linkLabel: "Business",
    },
    {
      id: "pay",
      label: "A way to pay switched on",
      done: Boolean(switches?.paymentMethods?.length),
      detail: "Guests see no way to pay under Book until card, Thai QR or bank transfer is on.",
      href: "/admin/settings?tab=guestPayments",
      linkLabel: "Guest payments",
    },
    {
      id: "map",
      label: "Google Maps link saved",
      done: facts.mapsLink,
      detail: "Guests see your address to copy, with no map, until you add your place’s link.",
      href: "/admin/settings",
      linkLabel: "Business",
    },
    {
      id: "reviews",
      label: "Google reviews link saved",
      done: facts.reviewsLink,
      detail: "Paste your listing’s link. Guests see it once you switch it on.",
      href: "/admin/settings?tab=website",
      linkLabel: "Website",
    },
    {
      id: "villa",
      label: "A published villa with photos and a price",
      done: facts.villaReady,
      detail: "Add photos and a nightly price, then publish the villa.",
      href: "/admin/properties",
      linkLabel: "Villas",
    },
    {
      id: "ai",
      label: "AI key set",
      done: facts.aiProblem === null,
      detail: `${facts.aiProblem}. Set it in the Convex dashboard (Settings, Environment variables).`,
      href: "/admin/settings?tab=ai",
      linkLabel: "AI settings",
    },
    {
      id: "email",
      label: "Email sending set up",
      done: facts.email,
      detail: "Set RESEND_API_KEY and EMAIL_FROM in Convex.",
      href: "/admin/settings?tab=notifications",
      linkLabel: "Email settings",
      testEmail: true,
    },
    {
      id: "stripe",
      label: "Stripe payments set up",
      done: facts.stripe,
      detail: "Set STRIPE_SECRET_KEY and STRIPE_WEBHOOK_SECRET in Convex, and add the webhook in Stripe.",
      href: "/admin/settings?tab=channels",
      linkLabel: "Backend services",
      copy: CONVEX_SITE ? { label: "Stripe webhook URL", value: `${CONVEX_SITE}/stripe/webhook` } : undefined,
    },
    {
      id: "secret",
      label: "Social card image conversion",
      done: facts.messagingImageSecret,
      detail: "Set MESSAGING_IMAGE_SECRET in Convex and Vercel to authorize social card image conversion.",
      href: "/admin/settings?tab=channels",
      linkLabel: "Backend services",
    },
    ...channelItems,
    // Only for an app Meta runs where the AI answers: elsewhere there is nothing for staff replies to pause.
    ...(META_APPS.some((channel) => facts.channelsAi[channel] && facts.channelsReplied[channel])
      ? [{
          id: "meta-app",
          label: "Replies from Meta’s apps pause the AI",
          done: facts.metaAppId,
          detail: "Set META_APP_ID in Convex. Until then the AI can answer over a reply typed in Meta’s apps.",
          href: "/admin/settings?tab=channels" as const,
          linkLabel: "Channels",
        }]
      : []),
    {
      id: "ical",
      label: "Another site’s calendar connected",
      done: facts.icalSynced,
      detail: "Connect Airbnb, Booking.com or another site, so a night sold there closes here.",
      href: "/admin/hotel?panel=ota-calendars",
      linkLabel: "Calendar links",
    },
  ];
  return { items, loading: false };
}

function CopyButton({ label, value }: { label: string; value: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <span className="flex min-w-0 max-w-full items-center gap-1.5">
      <code className="min-w-0 truncate rounded bg-muted px-1.5 py-0.5 text-xs">{value}</code>
      <Button
        type="button"
        size="sm"
        variant="ghost"
        className="h-7 shrink-0 px-2"
        aria-label={`Copy ${label}`}
        onClick={async () => {
          await navigator.clipboard.writeText(value);
          setCopied(true);
          setTimeout(() => setCopied(false), 2000);
        }}
      >
        <Copy aria-hidden className="size-3.5" />
        {copied ? "Copied" : "Copy"}
      </Button>
    </span>
  );
}

function TestEmailButton() {
  const sendTestEmail = useAction(api.settings.emails.sendTestEmail);
  const [state, setState] = useState<{ busy: boolean; result?: { ok: boolean; message: string } }>({ busy: false });
  return (
    <span className="flex min-w-0 flex-wrap items-center gap-2">
      <Button
        type="button"
        size="sm"
        variant="outline"
        className="h-7 shrink-0"
        disabled={state.busy}
        onClick={async () => {
          setState({ busy: true });
          try {
            setState({ busy: false, result: await sendTestEmail({}) });
          } catch (err) {
            setState({ busy: false, result: { ok: false, message: errorText(err, "Could not send the test email.") } });
          }
        }}
      >
        {state.busy ? <Spinner label="Sending" className="size-3.5 text-current" /> : null}
        Send test email
      </Button>
      {state.result ? (
        <span role="status" className={cn("min-w-0 break-words text-xs [overflow-wrap:anywhere]", state.result.ok ? TONES.success.text : "text-destructive")}>
          {state.result.message}
        </span>
      ) : null}
    </span>
  );
}

/** Setup checklist card for Settings. Starts collapsed once everything is done, or shows a compact link on other tabs. */
export function SetupChecklistCard({ compact = false, className }: { compact?: boolean; className?: string } = {}) {
  const { items, loading } = useSetupChecklist();
  if (loading) return null;
  const done = items.filter((item) => item.done).length;
  const complete = done === items.length;

  if (compact) {
    return (
      <div
        data-testid="setup-checklist-link"
        className={cn(
          "flex min-w-0 max-w-full flex-wrap items-center justify-between gap-x-3 gap-y-2 rounded-xl border border-border bg-card px-4 py-3",
          className,
        )}
      >
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-1">
          <span className="text-sm font-semibold text-foreground">{complete ? "Setup complete" : "Finish setting up"}</span>
          <span className="text-xs text-muted-foreground">
            {done} of {items.length} done
          </span>
          <span aria-hidden className="h-1.5 w-16 shrink-0 overflow-hidden rounded-full bg-muted sm:w-20">
            <span className={cn("block h-full", TONES.success.dot)} style={{ width: `${(done / items.length) * 100}%` }} />
          </span>
        </div>
        <ButtonLink href="/admin/settings" variant="outline" size="sm" className="shrink-0">
          {complete ? "View checklist" : "Open checklist"}
        </ButtonLink>
      </div>
    );
  }

  return (
    <details open={!complete} className={cn("group min-w-0 max-w-full border border-border bg-card", className)}>
      <summary className="flex min-w-0 cursor-pointer list-none items-center gap-3 px-4 py-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
        <span className="min-w-0 flex-1">
          <span className="block break-words text-base font-semibold text-foreground">{complete ? "Setup complete" : "Finish setting up"}</span>
          <span className="block text-xs text-muted-foreground">
            {done} of {items.length} done
          </span>
        </span>
        <span aria-hidden className="h-1.5 w-20 shrink-0 overflow-hidden rounded-full bg-muted sm:w-24">
          <span className={cn("block h-full", TONES.success.dot)} style={{ width: `${(done / items.length) * 100}%` }} />
        </span>
      </summary>
      {/* Work still to do comes first; finished steps (and their copy/test actions) fold away below. */}
      {complete ? (
        <ChecklistRows items={items} />
      ) : (
        <>
          <ChecklistRows items={items.filter((item) => !item.done)} />
          {done > 0 ? (
            <Disclosure
              label={`Completed (${done})`}
              className="border-t border-border [&>summary]:px-4"
              contentClassName="p-0"
              data-testid="setup-checklist-completed"
            >
              <ChecklistRows items={items.filter((item) => item.done)} />
            </Disclosure>
          ) : null}
        </>
      )}
    </details>
  );
}

function ChecklistRows({ items }: { items: readonly Item[] }) {
  return (
      <ul className="min-w-0 divide-y divide-border border-t border-border">
        {items.map((item) => (
          <li key={item.id} className="flex min-w-0 gap-3 px-4 py-3">
            {item.done ? (
              <CheckCircle2 aria-hidden="true" className={cn("mt-0.5 size-4 shrink-0", TONES.success.text)} />
            ) : (
              <Circle aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
            )}
            <div className="grid min-w-0 flex-1 grid-cols-[minmax(0,1fr)] gap-1.5">
              <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
                <span className={cn("min-w-0 break-words text-sm [overflow-wrap:anywhere]", item.done ? "text-muted-foreground" : "font-medium text-foreground")}>
                  {item.label}
                  <span className="sr-only">{item.done ? " (done)" : " (to do)"}</span>
                </span>
                <Link href={item.href} className="shrink-0 text-xs text-muted-foreground underline underline-offset-2 hover:text-foreground">
                  {item.linkLabel}
                </Link>
              </div>
              {!item.done && item.detail ? <p className="min-w-0 break-words text-xs text-muted-foreground [overflow-wrap:anywhere]">{item.detail}</p> : null}
              {item.copy ? <CopyButton {...item.copy} /> : null}
              {item.testEmail && item.done ? <TestEmailButton /> : null}
            </div>
          </li>
        ))}
      </ul>
  );
}
