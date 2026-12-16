import { api } from "convex/_generated/api";
import { useMutation, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { Check, Copy, Link2, QrCode as QrIcon, Share } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { useLocale, useTranslations } from "use-intl";
import { ContactAppBrandIcon } from "@/components/chat/ContactAppBrandIcon";
import { Button } from "@/components/ui/button";
import { NotificationStack } from "@/components/ui/notification-stack";
import { ProgressPlan, type ProgressStep } from "@/components/ui/progress-plan";
import { QrCode } from "@/components/ui/qr-code";
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "@/components/ui/sheet";
import { getLocalizedResort } from "@/lib/i18n/public-content";
import { usePublicMessages } from "@/lib/i18n/use-public-messages";
import { displayLink, fillShareMessage, inviteLink, shareHref, shareLang, useInviteText, type FriendOffer, type ShareChannel } from "@/lib/invite/invite-text";
import { cn } from "@/lib/utils";
import { formatDate } from "@/shared/format";
import { AccountGate } from "./AccountGate";
import { ItemList, ItemRow, LoadingBlock, Notice, PageTitle, SectionBoundary, SectionTitle } from "./AccountParts";
import { PassCard } from "./PassCard";

/**
 * My account › Invite friends. The guest's card (the offer and their reward, the
 * rules on the back), their link with Copy and the share apps the owner turned on, the friends they
 * invited (a first letter and how far each is, nothing else) and the credit invites earned them.
 */
export function AccountInvite() {
  return <AccountGate>{() => <SectionBoundary><InviteBody /></SectionBoundary>}</AccountGate>;
}

type Mine = Extract<NonNullable<FunctionReturnType<typeof api.marketing.invites.mine>>, { enabled: true }>;
type Friends = NonNullable<FunctionReturnType<typeof api.marketing.invites.myFriends>>;
type Friend = Friends["friends"][number];

/** The round icon button the site footer uses for LINE and WhatsApp. */
const ICON_BUTTON = "inline-flex size-11 shrink-0 items-center justify-center rounded-full text-foreground transition hover:bg-gold/10 focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-ring/40";
const APPS = [
  { id: "line", app: "line", label: "LINE" },
  { id: "whatsapp", app: "whatsapp", label: "WhatsApp" },
  { id: "messenger", app: "facebook", label: "Messenger" },
] as const;

function InviteBody() {
  const t = useTranslations("Invite");
  const account = useTranslations("Account");
  const mine = useQuery(api.marketing.invites.mine, {});
  const friends = useQuery(api.marketing.invites.myFriends, {});
  if (mine === undefined) return <LoadingBlock label={account("loading")} />;
  if (mine === null) return <Notice role="alert">{account("loadFailed")}</Notice>;
  if (!mine.enabled) return <div className="grid max-w-xl gap-4"><PageTitle>{t("title")}</PageTitle><Notice>{t("closedOff")}</Notice></div>;

  return (
    <div className="grid max-w-xl gap-6" data-testid="account-invite">
      <PageTitle>{t("title")}</PageTitle>
      {friends ? <SinceLastVisit friends={friends} code={mine.code} /> : null}
      {mine.eligible ? <InviteCard mine={mine} /> : <Closed mine={mine} />}
      {friends === undefined ? <LoadingBlock lines={2} label={account("loading")} /> : friends ? <FriendsSection friends={friends} mine={mine} /> : null}
      {friends && (friends.credit.given > 0 || friends.credit.waiting > 0) ? <CreditPass friends={friends} /> : null}
    </div>
  );
}

function Closed({ mine }: { mine: Mine }) {
  const t = useTranslations("Invite");
  const text = {
    invites_off: t("closedOff"),
    no_completed_stay: t("closedStay"),
    not_member: t("closedMember"),
    below_tier: t("closedTier", { tier: mine.terms.tier }),
    paused: t("closedPaused"),
  }[mine.reason ?? "no_completed_stay"];
  return (
    <ItemList label={t("title")}>
      <ItemRow title={text} detail={t("closedNote")} testId="invite-closed" />
    </ItemList>
  );
}

function InviteCard({ mine }: { mine: Mine }) {
  const t = useTranslations("Invite");
  const text = useInviteText();
  const [flipped, setFlipped] = useState(false);
  const offers = mine.offers as FriendOffer[];
  const terms = mine.terms;
  const offerList = text.list(offers.map(text.offer));
  return (
    <section aria-label={t("title")} className="grid gap-3">
      <PassCard
        id="invite-card"
        label={t("cardLabel")}
        tone="member"
        flipped={flipped}
        onFlippedChange={setFlipped}
        labels={{ flip: t("flip"), unflip: t("unflip"), showingFront: t("showingFront"), showingBack: t("showingBack") }}
        front={
          <>
            <span className="grid pr-24 text-[clamp(10px,3cqw,11px)] font-bold uppercase tracking-[0.18em] text-[#f2dca8]">{t("title")}</span>
            <span className="grid gap-1">
              <span data-testid="invite-headline" className="font-serif text-[clamp(22px,9.4cqw,36px)] font-semibold leading-none">{text.headline(offers, terms.reward)}</span>
              <span className="text-[clamp(11px,3.5cqw,12.5px)] opacity-85">
                {offers[0] ? t("cardLine", { offer: text.offer(offers[0]), reward: text.reward(terms.reward) }) : t("cardLineNoOffer", { reward: text.reward(terms.reward) })}
              </span>
            </span>
          </>
        }
        back={
          <>
            <span className="pr-24 font-serif text-[clamp(16px,5.6cqw,21px)] font-semibold">{t("flip")}</span>
            <ol data-testid="invite-rules" className="m-0 grid list-decimal gap-1 pl-4 text-[clamp(11px,3.4cqw,12.5px)]">
              {offers.length ? <li>{t(terms.newGuestStrict ? "ruleNewGuests" : "ruleFirstBooking", { offers: offerList })}</li> : null}
              <li>{t("ruleBookWithin", { days: terms.bookWithinDays })}</li>
              <li>{t("ruleReward", { days: terms.releaseDays, reward: text.reward(terms.reward), cap: terms.capPerYear })}</li>
            </ol>
          </>
        }
      />
      {mine.code && mine.path ? <ShareRow mine={mine} path={mine.path} /> : <MakeLink />}
    </section>
  );
}

function MakeLink() {
  const t = useTranslations("Invite");
  const ensure = useMutation(api.marketing.invites.ensureMine);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState(false);
  async function create() {
    setPending(true);
    setError(false);
    try {
      await ensure({});
    } catch {
      setError(true);
    } finally {
      setPending(false);
    }
  }
  return (
    <div className="grid gap-2">
      <Button type="button" size="sm" className="justify-self-start" disabled={pending} onClick={() => void create()}>{t("getLink")}</Button>
      {error ? <Notice tone="warn" role="alert">{t("getLinkFailed")}</Notice> : null}
    </div>
  );
}

function ShareRow({ mine, path }: { mine: Mine; path: string }) {
  const t = useTranslations("Invite");
  const text = useInviteText();
  const locale = useLocale();
  const resort = getLocalizedResort(usePublicMessages()).name;
  const [link] = useState(() => inviteLink(path));
  const [sheet, setSheet] = useState<"share" | "qr" | null>(null);
  const [copied, setCopied] = useState(false);
  const [copyFailed, setCopyFailed] = useState(false);
  const [canShare, setCanShare] = useState(false);
  const has = (channel: ShareChannel) => mine.share.channels.includes(channel);
  const lang = shareLang(locale);
  const message = fillShareMessage(mine.share.message[lang], {
    name: mine.firstName, resort, offer: text.shareOffer(mine.offers[0] as FriendOffer | undefined, lang), link,
  });

  // eslint-disable-next-line react-hooks/set-state-in-effect -- the Web Share API exists only in the browser
  useEffect(() => setCanShare(typeof navigator !== "undefined" && typeof navigator.share === "function"), []);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1600);
    return () => clearTimeout(timer);
  }, [copied]);

  async function copy() {
    setCopyFailed(false);
    try {
      await navigator.clipboard.writeText(link);
      setCopied(true);
    } catch {
      setCopyFailed(true);
    }
  }
  async function more() {
    try {
      await navigator.share({ title: resort, text: message, url: link });
    } catch {
      // Cancelled by the guest, or not allowed: nothing to do.
    }
  }

  return (
    <div className="grid gap-1.5">
      <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-1 rounded-md border border-border bg-background py-1 pl-3 pr-1">
        <input
          readOnly
          value={displayLink(link)}
          aria-label={t("linkLabel")}
          data-testid="invite-link"
          onFocus={(event) => event.currentTarget.select()}
          className="min-w-0 truncate rounded-sm bg-transparent font-mono text-xs font-semibold text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
        />
        {has("copy") ? (
          <Button type="button" size="sm" variant={copied ? "default" : "ghost"} className="gap-1.5 px-2.5" onClick={() => void copy()}>
            {copied ? <Check className="size-3.5" aria-hidden="true" /> : <Copy className="size-3.5" aria-hidden="true" />}
            {copied ? t("copied") : t("copy")}
          </Button>
        ) : null}
      </div>
      {copyFailed ? <Notice tone="warn" role="alert">{t("copyFailed")}</Notice> : null}
      <div className="flex items-center gap-0.5">
        <span className="mr-auto text-xs text-muted-foreground">{t("sendOn")}</span>
        {APPS.filter((app) => has(app.id)).map((app) => (
          <button key={app.id} type="button" aria-label={t("sendOnApp", { app: app.label })} title={app.label} className={ICON_BUTTON} onClick={() => setSheet("share")}>
            <ContactAppBrandIcon app={app.app} className="size-6" iconClassName={app.id === "line" ? undefined : "size-4"} />
          </button>
        ))}
        {has("qr") ? (
          <button type="button" aria-label={t("showQr")} title={t("showQr")} className={ICON_BUTTON} onClick={() => setSheet("qr")}>
            <QrIcon className="size-5" aria-hidden="true" />
          </button>
        ) : null}
        <button type="button" aria-label={t("moreWays")} title={t("moreWays")} className={ICON_BUTTON} onClick={() => (canShare ? void more() : setSheet("share"))}>
          <Share className="size-5" aria-hidden="true" />
        </button>
      </div>
      <Sheet open={sheet === "share"} onOpenChange={(open) => setSheet(open ? "share" : null)}>
        <SheetContent side="bottom" header={<SheetTitle>{t("shareTitle")}</SheetTitle>}>
          <SheetDescription>{t("shareDescription")}</SheetDescription>
          <p data-testid="invite-message" className="mt-3 whitespace-pre-line rounded-2xl rounded-bl-sm bg-muted p-3 text-sm [overflow-wrap:anywhere]">{message}</p>
          <ul className="mt-4 flex flex-wrap justify-around gap-2 pb-2">
            {APPS.filter((app) => has(app.id)).map((app) => (
              <ShareTile key={app.id} label={app.label} href={shareHref(app.id, message, link)}>
                <ContactAppBrandIcon app={app.app} className="size-11" iconClassName="size-6" />
              </ShareTile>
            ))}
            {has("copy") ? (
              <ShareTile label={copied ? t("copied") : t("copyLink")} onClick={() => void copy()}>
                <span className="grid size-11 place-items-center rounded-full bg-muted"><Link2 className="size-5" aria-hidden="true" /></span>
              </ShareTile>
            ) : null}
          </ul>
        </SheetContent>
      </Sheet>
      <Sheet open={sheet === "qr"} onOpenChange={(open) => setSheet(open ? "qr" : null)}>
        <SheetContent side="bottom" header={<SheetTitle>{t("qrTitle")}</SheetTitle>}>
          <SheetDescription>{t("qrDescription")}</SheetDescription>
          <div className="mx-auto mt-4 w-full max-w-[240px] pb-4"><QrCode value={link} label={t("qrLabel")} /></div>
        </SheetContent>
      </Sheet>
    </div>
  );
}

function ShareTile({ label, href, onClick, children }: { label: string; href?: string; onClick?: () => void; children: ReactNode }) {
  const tile = "grid justify-items-center gap-1 rounded-lg p-1 text-[11px] font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring/40";
  // Web share pages open in a new tab; an app link (Messenger's fb-messenger://) hands over in place.
  const web = href !== undefined && /^https?:/i.test(href);
  return (
    <li>
      {href ? (
        <a href={href} {...(web ? { target: "_blank", rel: "noopener noreferrer" } : {})} className={tile}>{children}{label}</a>
      ) : (
        <button type="button" onClick={onClick} className={tile}>{children}{label}</button>
      )}
    </li>
  );
}

/** A friend's first letter in place of a photo: inviters never see a friend's name or stay. */
function Initial({ children, gold }: { children: string; gold?: boolean }) {
  return <span aria-hidden="true" className={cn("grid size-9 shrink-0 place-items-center rounded-full text-[13px] font-bold", gold ? "bg-gold/15 text-gold-text" : "bg-muted text-muted-foreground")}>{children}</span>;
}

function useFriendText() {
  const t = useTranslations("Invite");
  const text = useInviteText();
  const locale = useLocale();
  const date = (at: number) => formatDate(at, { locale, year: false });
  return {
    detail: (friend: Friend) => {
      if (friend.step === "cancelled") return t("friendCancelled");
      if (friend.stayedAt !== undefined && (friend.step === "stayed" || friend.step === "credit")) {
        return t("friendStayedIn", { kind: friend.kind, month: formatDate(friend.stayedAt, { locale, style: "monthYear" }) });
      }
      return friend.step === "staying" ? t("stepStaying", { kind: friend.kind }) : t("stepBooked", { kind: friend.kind });
    },
    value: (friend: Friend) => {
      if (friend.rewardState === "added") return `+${text.money(friend.reward)}`;
      if (friend.rewardState === "capped") return t("rewardCapped");
      if (friend.rewardState === "cancelled" || friend.reward <= 0) return null;
      return t("rewardWaiting", { amount: text.money(friend.reward) });
    },
    steps: (friend: Friend, releaseDays: number): ProgressStep[] => {
      const stayed = friend.step === "stayed" || friend.step === "credit";
      const credit = friend.rewardState === "added"
        ? { title: t("stepCreditAdded", { amount: text.money(friend.reward) }), detail: friend.creditAt ? t("stepCreditOn", { date: date(friend.creditAt) }) : undefined, status: "done" as const }
        : friend.rewardState === "capped"
          ? { title: t("stepCreditCapped"), status: stayed ? "done" as const : "pending" as const }
          : friend.rewardState === "cancelled"
            ? { title: t("stepCreditCancelled"), status: "done" as const }
            : {
                // A percentage reward is known once the friend pays.
                title: friend.reward > 0 ? t("stepCredit", { amount: text.money(friend.reward) }) : t("creditTitle"),
                detail: friend.releaseAt ? t("stepCreditDue", { date: date(friend.releaseAt) }) : t("stepCreditAfter", { days: releaseDays }),
                status: "pending" as const,
              };
      return [
        { id: "book", title: t("stepBooked", { kind: friend.kind }), detail: date(friend.bookedAt), status: "done" },
        {
          id: "stay",
          title: stayed ? t("stepStayed", { kind: friend.kind }) : t("stepStaying", { kind: friend.kind }),
          status: friend.step === "cancelled" ? "pending" : stayed ? "done" : friend.step === "staying" ? "running" : "pending",
        },
        { id: "credit", ...credit },
      ];
    },
  };
}

function FriendsSection({ friends, mine }: { friends: Friends; mine: Mine }) {
  const t = useTranslations("Invite");
  const text = useInviteText();
  const words = useFriendText();
  const [newest, ...others] = friends.friends;
  const next = friends.milestones.find((milestone) => !milestone.reached);
  const reached = [...friends.milestones].reverse().find((milestone) => milestone.reached);
  const milestone = next ?? reached;
  return (
    <section aria-labelledby="invite-friends" className="grid gap-1">
      <SectionTitle id="invite-friends" extra={<span className="text-xs tabular-nums text-muted-foreground">{t("friendsCount", { count: friends.friends.length })}</span>}>
        {t("friendsTitle")}
      </SectionTitle>
      {!newest ? <p className="py-2 text-sm text-muted-foreground">{t("friendsEmpty")}</p> : null}
      {newest ? (
        <ProgressPlan
          title={`${newest.initial}.`}
          steps={words.steps(newest, mine.terms.releaseDays)}
          copy={{
            progress: (step, total) => t("planProgress", { step, total }),
            finished: (total) => t("planFinished", { total }),
            statuses: { done: t("statusDone"), running: t("statusRunning"), pending: t("statusPending") },
          }}
        />
      ) : null}
      <ItemList label={t("friendsLabel")}>
        {others.map((friend) => (
          <ItemRow key={friend.id} testId="invite-friend" media={<Initial>{friend.initial}</Initial>} title={`${friend.initial}.`} detail={words.detail(friend)} value={words.value(friend)} />
        ))}
        {milestone ? (
          <ItemRow
            testId="invite-milestone"
            media={<Initial gold>{String(milestone.friends)}</Initial>}
            title={t("milestoneTitle", { count: milestone.friends })}
            detail={milestone.reached ? t("milestoneReached") : t("milestoneToGo", { left: Math.max(milestone.friends - friends.rewarded, 1), bonus: text.money(milestone.bonus) })}
            value={milestone.reached ? `+${text.money(milestone.bonus)}` : `${friends.rewarded} / ${milestone.friends}`}
          />
        ) : null}
      </ItemList>
      <p className="text-xs text-muted-foreground">{t("rewardsThisYear", { used: friends.rewardsThisYear, cap: friends.capPerYear })}</p>
    </section>
  );
}

function CreditPass({ friends }: { friends: Friends }) {
  const t = useTranslations("Invite");
  const text = useInviteText();
  const [flipped, setFlipped] = useState(false);
  const { credit } = friends;
  return (
    <section aria-labelledby="invite-credit" className="grid gap-2">
      <SectionTitle id="invite-credit">{t("creditTitle")}</SectionTitle>
      <PassCard
        id="invite-credit-card"
        label={t("creditLabel")}
        tone="credit"
        flipped={flipped}
        onFlippedChange={setFlipped}
        labels={{ flip: t("creditDetails"), unflip: t("unflip"), showingFront: t("showingFront"), showingBack: t("showingBack") }}
        front={
          <>
            <span className="grid pr-24 font-serif text-[clamp(17px,6.4cqw,24px)] font-semibold leading-tight">{t("creditTitle")}</span>
            <span className="flex items-end justify-between gap-3">
              <span className="text-[clamp(10px,3cqw,11px)] font-bold uppercase tracking-[0.18em]">{t("creditFrom")}</span>
              <b data-testid="invite-credit-total" className="text-[clamp(22px,9cqw,34px)] font-semibold tabular-nums">{text.money(credit.given)}</b>
            </span>
          </>
        }
        back={
          <span className="grid gap-1">
            <span className="font-serif text-lg font-semibold">{t("creditTerms", { months: credit.validMonths, where: text.where(credit.usableAt) })}</span>
            {credit.used > 0 ? <span className="text-sm">{t("creditUsed", { amount: text.money(credit.used) })}</span> : null}
            {credit.waiting > 0 ? <span className="text-sm">{t("creditWaiting", { amount: text.money(credit.waiting) })}</span> : null}
          </span>
        }
      />
    </section>
  );
}

const SEEN_KEY = "invite:seen-at";

/** Credit added since the guest last opened this tab, as a stack under its own title. */
function SinceLastVisit({ friends, code }: { friends: Friends; code?: string }) {
  const t = useTranslations("Invite");
  const text = useInviteText();
  const [since] = useState(() => {
    try {
      return Number(window.localStorage.getItem(SEEN_KEY) ?? Number.NaN);
    } catch {
      return Number.NaN;
    }
  });
  useEffect(() => {
    try {
      window.localStorage.setItem(SEEN_KEY, String(Date.now()));
    } catch {
      // Blocked storage: every visit is the first.
    }
  }, [code]);
  // The first visit has nothing to compare with.
  const items = Number.isFinite(since)
    ? friends.friends.filter((friend) => friend.creditAt !== undefined && friend.creditAt > since).map((friend) => ({
        id: friend.id,
        title: t("sinceCredit", { amount: text.money(friend.reward) }),
        body: t("sinceCreditBody", { initial: friend.initial }),
      }))
    : [];
  if (!items.length) return null;
  return (
    <section aria-labelledby="invite-since" className="grid gap-2">
      <SectionTitle id="invite-since">{t("sinceTitle")}</SectionTitle>
      <NotificationStack
        items={items}
        label={t("sinceTitle")}
        copy={{ showAll: (count) => t("showAll", { count }), showLess: t("showLess"), dismiss: (title) => t("dismiss", { title }) }}
      />
    </section>
  );
}
