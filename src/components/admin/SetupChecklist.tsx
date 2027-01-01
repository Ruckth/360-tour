import type { AppHref } from "@/platform/href";
import { useAction, useMutation } from "convex/react";
import { api } from "convex/_generated/api";
import { CheckCircle2, Circle, Copy } from "lucide-react";
import Link from "@/platform/link";
import type { FunctionReturnType } from "convex/server";
import { useState } from "react";
import { Button, ButtonLink } from "@/components/ui/button";
import { Disclosure } from "@/components/ui/disclosure";
import { Spinner } from "@/components/ui/spinner";
import { CHANNEL_WEBHOOK_PATH, type ChannelConfigStatus, type ChannelKey } from "@/lib/admin/channel-config";
import type { OptionalSetup } from "convex/shared/siteSettings";
import { errorText } from "@/shared/format/errors";
import { cn } from "@/lib/utils";
import { sourceLabel } from "./labels";
import { useStaffAccess } from "./staff-access";
import { TONES } from "./status-tones";
import { useChannelConfig, type ChannelConfig } from "./useChannelConfig";
import { useKeptQuery } from "@/shared/convex/kept-queries";

/** The jobs a resort sets up, in the order they are listed. */
const GROUPS = [
  ["business", "Villas and business"],
  ["spa", "Spa"],
  ["shop", "Shop"],
  ["payments", "Payments"],
  ["chats", "Chats"],
] as const;

type Item = {
  id: string;
  /** "developer" rows need the person who looks after the website; they fold into one line. */
  group: (typeof GROUPS)[number][0] | "developer";
  /** A resort that does not need this one can say so. */
  optional?: OptionalSetup;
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

type Facts = FunctionReturnType<typeof api.settings.settings.setupChecklist>;

/** Setup items computed from existing data: Convex env and records, plus the website's channel env vars. */
function setupList(facts: Facts, config: Pick<Extract<ChannelConfig, { state: "ready" }>, "state" | "channels"> | Exclude<ChannelConfig, { state: "ready" }>) {
  const notUsed = new Set<string>(facts.notUsed ?? []);
  const channels = Object.keys(CHANNEL_WEBHOOK_PATH) as ChannelKey[];

  const channelItems = channels.map((channel): Item => {
    const env = config.state === "ready" ? config.channels[channel] : null;
    const replied = facts.channelsReplied[channel];
    return {
      id: `channel-${channel}`,
      group: "chats",
      optional: `channel-${channel}`,
      label: `${sourceLabel(channel)} connected`,
      done: Boolean(env?.configured) && replied,
      detail:
        config.state === "loading"
          ? "Checking the website configuration…"
          : config.state === "error"
            ? `Could not check the website configuration: ${config.message}`
            : !env?.configured
              ? "Its keys are not in yet. The person who looks after your website adds them."
              : replied
                ? undefined
                : facts.channelsAi[channel]
                  ? "Send a test message to confirm the AI replies."
                  : "Send a test message to confirm it arrives in Chats.",
      href: "/admin/settings?tab=channels",
      linkLabel: "Channel health",
    };
  });
  /** What the person who looks after the website needs for a chat that does not work yet. Not steps of their own. */
  const channelKeys = channels.flatMap((channel) => {
    if (notUsed.has(`channel-${channel}`) || channelItems.find((item) => item.id === `channel-${channel}`)!.done) return [];
    const env = config.state === "ready" ? config.channels[channel] : null;
    const missing = env ? Object.entries(env.vars).filter(([, set]) => !set).map(([name]) => name) : [];
    const url = CONVEX_SITE ? `${CONVEX_SITE}${CHANNEL_WEBHOOK_PATH[channel]}` : null;
    if (!missing.length && !url) return [];
    return [{ channel, missing, copy: url ? { label: `${sourceLabel(channel)} webhook URL`, value: url } : null }];
  });

  const items: Item[] = [
    {
      id: "profile",
      group: "business",
      label: "Business profile saved",
      done: facts.profileSaved,
      detail: "Save your business name, contact details and check-in times.",
      href: "/admin/settings",
      linkLabel: "Business",
    },
    // The facts guests read under Book and on villa pages.
    {
      id: "cancellation",
      group: "business",
      label: "Your own cancellation policy",
      done: facts.ownCancellationPolicy,
      detail: "Guests see no cancellation rule under Book until you write yours.",
      href: "/admin/settings",
      linkLabel: "Business",
    },
    {
      id: "villa",
      group: "business",
      label: "A published villa with photos and a price",
      done: facts.villaReady,
      detail: "Add photos and a nightly price, then publish the villa.",
      href: "/admin/properties",
      linkLabel: "Villas",
    },
    {
      id: "map",
      group: "business",
      optional: "map",
      label: "Google Maps link saved",
      done: facts.mapsLink,
      detail: "Guests see your address to copy, with no map, until you add your place’s link.",
      href: "/admin/settings",
      linkLabel: "Business",
    },
    {
      id: "reviews",
      group: "business",
      optional: "reviews",
      label: "Google reviews link saved",
      done: facts.reviewsLink,
      detail: "Paste your listing’s link. Guests see it once you switch it on.",
      href: "/admin/settings?tab=website",
      linkLabel: "Website",
    },
    {
      id: "calendar",
      group: "business",
      optional: "calendar",
      label: "Another site’s calendar connected",
      done: facts.icalSynced,
      detail: "Connect Airbnb, Booking.com or another site, so a night sold there closes here.",
      href: "/admin/hotel?panel=ota-calendars",
      linkLabel: "Calendar links",
    },
    {
      id: "spa",
      group: "spa",
      optional: "spa",
      label: "A spa service guests can book",
      done: facts.spaReady !== false,
      detail: "Add a service with its length and price.",
      href: "/admin/staff/services",
      linkLabel: "Services",
    },
    {
      id: "therapist",
      group: "spa",
      optional: "therapist",
      label: "A therapist who takes appointments",
      done: facts.therapistReady !== false,
      detail: "Add your therapists and their working hours.",
      href: "/admin/staff/staff",
      linkLabel: "Therapists",
    },
    {
      id: "products",
      group: "shop",
      optional: "products",
      label: "A product to sell",
      done: facts.productsReady !== false,
      detail: "Add a product with its price.",
      href: "/admin/stock/products",
      linkLabel: "Products",
    },
    {
      id: "pay",
      group: "payments",
      label: "A way to pay switched on",
      done: Boolean(facts.paymentMethods?.length),
      detail: "Guests see no way to pay under Book until card, Thai QR or bank transfer is on.",
      href: "/admin/settings?tab=guestPayments",
      linkLabel: "Guest payments",
    },
    {
      id: "bank",
      group: "payments",
      optional: "bank",
      label: "Your bank account saved",
      done: facts.bankAccount !== false,
      detail: "Guests who pay by bank transfer are shown this account.",
      href: "/admin/settings?tab=guestPayments",
      linkLabel: "Guest payments",
    },
    ...channelItems,
    {
      id: "admins",
      group: "developer",
      label: "Admin sign-in (Clerk and owner grant)",
      done: true,
      href: "/admin/settings?tab=team",
      linkLabel: "Team",
    },
    {
      id: "ai",
      group: "developer",
      label: "AI key set",
      done: facts.aiProblem === null,
      detail: `${facts.aiProblem}. Set it in the Convex dashboard (Settings, Environment variables).`,
      href: "/admin/settings?tab=ai",
      linkLabel: "AI settings",
    },
    {
      id: "email",
      group: "developer",
      label: "Email sending set up",
      done: facts.email,
      detail: "Set RESEND_API_KEY and EMAIL_FROM in Convex.",
      href: "/admin/settings?tab=notifications",
      linkLabel: "Email settings",
      testEmail: true,
    },
    {
      id: "stripe",
      group: "developer",
      optional: "stripe",
      label: "Stripe payments set up",
      done: facts.stripe,
      detail: "Set STRIPE_SECRET_KEY and STRIPE_WEBHOOK_SECRET in Convex, and add the webhook in Stripe.",
      href: "/admin/settings?tab=channels",
      linkLabel: "Backend services",
      copy: CONVEX_SITE ? { label: "Stripe webhook URL", value: `${CONVEX_SITE}/stripe/webhook` } : undefined,
    },
    {
      id: "images",
      group: "developer",
      optional: "images",
      label: "Social card image conversion",
      done: facts.messagingImageSecret,
      detail: "Set MESSAGING_IMAGE_SECRET in Convex and Vercel to authorize social card image conversion.",
      href: "/admin/settings?tab=channels",
      linkLabel: "Backend services",
    },
    // Only for an app Meta runs where the AI answers: elsewhere there is nothing for staff replies to pause.
    ...(META_APPS.some((channel) => facts.channelsAi[channel] && facts.channelsReplied[channel])
      ? [{
          id: "meta-app",
          group: "developer" as const,
          optional: "meta-app" as const,
          label: "Replies from Meta’s apps pause the AI",
          done: facts.metaAppId,
          detail: "Set META_APP_ID in Convex. Until then the AI can answer over a reply typed in Meta’s apps.",
          href: "/admin/settings?tab=channels" as const,
          linkLabel: "Channels",
        }]
      : []),
  ];
  const skipped = items.filter((item) => item.optional && !item.done && notUsed.has(item.optional));
  return { items: items.filter((item) => !skipped.includes(item)), skipped, channelKeys };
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
        variant="ghost"
        className="min-h-11 shrink-0 underline underline-offset-4"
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

const DONE_KEY = "setup-done";

/** The one way from an empty Today to the list, while it has steps left. Once it is done this browser stops asking. */
export function SetupLink() {
  const [done] = useState(() => { try { return localStorage.getItem(DONE_KEY) === "1"; } catch { return false; } });
  return done ? null : <SetupLeft />;
}

function SetupLeft() {
  const facts = useKeptQuery(api.settings.settings.setupChecklist, {});
  // The website's channel names are the server's own, so the list needs no second request here.
  if (!facts?.channelConfig) return null;
  const left = setupList(facts, { state: "ready", channels: facts.channelConfig as ChannelConfigStatus }).items.filter((item) => !item.done).length;
  if (!left) {
    try { localStorage.setItem(DONE_KEY, "1"); } catch { /* Asked again next time. */ }
    return null;
  }
  return <Link href="/admin/settings" className="inline-flex min-h-11 items-center justify-self-start text-sm font-semibold underline underline-offset-4">Finish setting up · {left} left</Link>;
}

/** Setup checklist card for Settings. Starts collapsed once everything is done, or shows a compact link on other tabs. */
export function SetupChecklistCard({ compact = false, className }: { compact?: boolean; className?: string } = {}) {
  const facts = useKeptQuery(api.settings.settings.setupChecklist, {});
  const config = useChannelConfig();
  const list = facts ? setupList(facts, config) : null;
  const owner = useStaffAccess().capabilities.manageTeam;
  if (!list) return null;
  const { items, skipped, channelKeys } = list;
  const done = items.filter((item) => item.done).length;
  const complete = done === items.length;

  if (compact) {
    return (
      <div
        data-testid="setup-checklist-link"
        className={cn(
          "flex min-w-0 max-w-full flex-wrap items-center justify-between gap-x-3 gap-y-2 border-t border-border py-3",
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
        <ButtonLink href="/admin/settings" variant="ghost" size="sm" className="min-h-11 shrink-0 underline underline-offset-4">
          {complete ? "View checklist" : "Open checklist"}
        </ButtonLink>
      </div>
    );
  }

  const jobs = items.filter((item) => item.group !== "developer");
  const developer = items.filter((item) => item.group === "developer");
  const developerLeft = developer.filter((item) => !item.done).length;
  const completed = complete ? [] : jobs.filter((item) => item.done);
  // Every open step a resort can do without, ticked or not, in the list's own order.
  const optional = [...items, ...skipped].filter((item) => item.optional && !item.done);
  const fold = "border-t border-border [&>summary]:px-4";

  return (
    <details open={!complete} className={cn("group min-w-0 max-w-full border-y border-border sm:rounded-lg sm:border", className)}>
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
      {/* Work still to do comes first, under the job it belongs to; finished steps fold away below. */}
      {GROUPS.map(([group, title]) => {
        const rows = jobs.filter((item) => item.group === group && (complete || !item.done));
        return rows.length ? (
          <section key={group} aria-label={title} className="border-t border-border">
            <h3 className="px-4 pt-3 text-xs font-semibold text-muted-foreground">{title}</h3>
            <ChecklistRows items={rows} />
          </section>
        ) : null;
      })}
      {developer.length ? (
        <Disclosure
          label="For the person who looks after your website"
          hint={developerLeft ? `${developerLeft} to do` : "done"}
          className={fold}
          contentClassName="border-t border-border p-0"
          data-testid="setup-checklist-developer"
        >
          <ChecklistRows items={developer} />
          {channelKeys.length ? (
            <ul className="min-w-0 divide-y divide-border border-t border-border">
              {channelKeys.map(({ channel, missing, copy }) => (
                <li key={channel} className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-1.5 px-4 py-3 text-xs text-muted-foreground">
                  <p className="min-w-0 break-words [overflow-wrap:anywhere]">
                    {missing.length
                      ? `${sourceLabel(channel)}: set ${missing.join(", ")} in Convex, then paste the webhook URL into the ${sourceLabel(channel)} console.`
                      : `${sourceLabel(channel)}: the webhook URL for its console.`}
                  </p>
                  {copy ? <CopyButton {...copy} /> : null}
                </li>
              ))}
            </ul>
          ) : null}
        </Disclosure>
      ) : null}
      {completed.length ? (
        <Disclosure label={`Completed (${completed.length})`} className={fold} contentClassName="border-t border-border p-0" data-testid="setup-checklist-completed">
          <ChecklistRows items={completed} />
        </Disclosure>
      ) : null}
      {owner && optional.length ? (
        <Disclosure label="Steps you don’t use" hint={skipped.length ? `${skipped.length} left out` : undefined} className={fold} contentClassName="px-4 pb-4" data-testid="setup-checklist-not-used">
          <NotUsed items={optional} skipped={skipped} />
        </Disclosure>
      ) : null}
    </details>
  );
}

/** One tick per step the resort can do without: ticked steps leave the list, and untick to bring them back. Remembered for the resort. */
function NotUsed({ items, skipped }: { items: readonly Item[]; skipped: readonly Item[] }) {
  const setSetupUse = useMutation(api.settings.settings.setSetupUse);
  const [busy, setBusy] = useState<string>();
  const [error, setError] = useState("");
  async function change(item: Item, used: boolean) {
    setBusy(item.id);
    setError("");
    try {
      await setSetupUse({ item: item.optional!, used });
    } catch (err) {
      setError(errorText(err, "Could not save that."));
    } finally {
      setBusy(undefined);
    }
  }
  return (
    <fieldset className="grid min-w-0 grid-cols-[minmax(0,1fr)]">
      <legend className="text-xs text-muted-foreground">Tick a step to leave it out of the list.</legend>
      {items.map((item) => {
        const out = skipped.includes(item);
        return (
          <label key={item.id} className="flex min-h-11 min-w-0 cursor-pointer items-center gap-3 text-sm">
            <input type="checkbox" className="size-4 shrink-0 accent-foreground" checked={out} disabled={busy !== undefined} onChange={() => void change(item, out)} />
            <span className={cn("min-w-0 break-words [overflow-wrap:anywhere]", out && "text-muted-foreground")}>{item.label}</span>
          </label>
        );
      })}
      {error ? <p role="alert" className="min-w-0 break-words text-xs text-destructive">{error}</p> : null}
    </fieldset>
  );
}

function ChecklistRows({ items }: { items: readonly Item[] }) {
  return (
      <ul className="min-w-0 divide-y divide-border">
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
