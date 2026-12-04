import { lastUsableAt } from "convex/shared/commerce";
import { api } from "convex/_generated/api";
import { useQuery } from "convex/react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { useState } from "react";
import { Dialog, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { localizeHref } from "@/i18n/routing";
import { accountHref } from "@/lib/account/account-links";
import { formatBusinessDate, formatResortInstant, formatSatang } from "@/lib/account/account-format";
import { resort } from "@/lib/data/resort-config";
import { cn } from "@/lib/utils";
import { useLocale, useTranslations } from "@/platform/intl";
import Link from "@/platform/link";
import { AccountGate } from "./AccountGate";
import { useAccountFrom } from "./AccountShell";
import { ItemList, ItemRow, LoadingBlock, Notice, PageTitle, SectionBoundary, SectionTitle } from "./AccountParts";
import { PassCard, type PassTone } from "./PassCard";
import type { Membership, Wallet, WalletItem } from "./account-types";
import { useResortToday } from "./useResortToday";

/** One card per membership, package, voucher and credit that can still be used. */
export type WalletCard = { key: string; kind: "membership"; membership: Membership } | { key: string; kind: WalletItem["kind"]; item: WalletItem };

const LIVE_STATES = new Set<WalletItem["state"]>(["active", "paused", "held"]);

export function walletCards(wallet: Wallet): { cards: WalletCard[]; ended: WalletItem[] } {
  const cards: WalletCard[] = wallet.membership ? [{ key: "membership", kind: "membership", membership: wallet.membership }] : [];
  const live = wallet.items.filter((item) => LIVE_STATES.has(item.state))
    .sort((a, b) => (a.expiresAt ?? Number.MAX_SAFE_INTEGER) - (b.expiresAt ?? Number.MAX_SAFE_INTEGER));
  for (const item of live) cards.push({ key: item.key, kind: item.kind, item });
  return { cards, ended: wallet.items.filter((item) => !LIVE_STATES.has(item.state)) };
}

const toneOf = (card: WalletCard): PassTone => (card.kind === "membership" ? "member" : card.kind);

export function AccountWallet() {
  return <AccountGate>{guest => <SectionBoundary><WalletBody name={guest.name} /></SectionBoundary>}</AccountGate>;
}

function WalletBody({ name }: { name: string }) {
  const t = useTranslations("Account");
  const today = useResortToday();
  const wallet = useQuery(api.pos.guestAccount.wallet, { today });
  if (wallet === undefined) return <><PageTitle>{t("walletTitle")}</PageTitle><LoadingBlock lines={4} label={t("loading")} /></>;
  if (wallet === null) return <><PageTitle>{t("walletTitle")}</PageTitle><Notice role="alert">{t("loadFailed")}</Notice></>;
  return <WalletView wallet={wallet} name={name} />;
}

function WalletView({ wallet, name }: { wallet: Wallet; name: string }) {
  const t = useTranslations("Account");
  const locale = useLocale();
  const { cards, ended } = walletCards(wallet);
  const [selection, setSelection] = useState({ key: cards[0]?.key, flipped: false });
  const [announce, setAnnounce] = useState("");
  const index = Math.max(0, cards.findIndex((card) => card.key === selection.key));
  const card = cards[index];
  if (card?.key !== selection.key) setSelection({ key: card?.key, flipped: false });

  function choose(next: number) {
    const target = cards[(next + cards.length) % cards.length];
    if (!target) return;
    setSelection({ key: target.key, flipped: false });
    setAnnounce(t("cardPosition", { name: cardName(target), index: cards.indexOf(target) + 1, total: cards.length }));
  }

  return (
    <div data-testid="account-wallet">
      <PageTitle sub={t("walletIntro")}>{t("walletTitle")}</PageTitle>
      {wallet.partial ? <div className="mb-4"><Notice tone="warn" role="status">{t("walletPartial")}</Notice></div> : null}
      {!card ? (
        <div className="grid justify-items-start gap-3">
          {wallet.partial ? null : <p className="text-sm text-muted-foreground">{t("walletEmptyLong")}</p>}
          <Button asChild variant="outline" className="min-h-11"><Link href={localizeHref("/services", locale)}>{t("browseSpa")}</Link></Button>
        </div>
      ) : (
        <div className="grid gap-8 md:grid-cols-[minmax(0,400px)_minmax(0,1fr)] md:gap-12">
          <div className="grid content-start gap-4">
            <section aria-label={t("walletCards")} className="mx-auto grid w-full max-w-[400px] gap-3">
              <PassCard
                key={card.key}
                id="wallet-pass"
                label={t("cardPosition", { name: cardName(card), index: index + 1, total: cards.length })}
                tone={toneOf(card)}
                front={<CardFront card={card} />}
                back={<CardBack card={card} />}
                flipped={selection.flipped}
                onFlippedChange={(flipped) => setSelection({ key: card.key, flipped })}
                onSwipe={cards.length > 1 ? direction => choose(index + direction) : undefined}
                labels={{ flip: t("flip"), unflip: t("unflip"), showingFront: t("showingFront"), showingBack: t("showingBack") }}
              />
              {cards.length > 1 ? (
                <div className="flex items-center justify-center gap-2">
                  <Button type="button" variant="outline" size="icon" className="size-11" aria-label={t("previousCard")} onClick={() => choose(index - 1)}>
                    <ChevronLeft className="size-5" aria-hidden="true" />
                  </Button>
                  <span className="min-w-14 text-center text-sm tabular-nums text-muted-foreground" data-testid="wallet-position">{index + 1} / {cards.length}</span>
                  <Button type="button" variant="outline" size="icon" className="size-11" aria-label={t("nextCard")} onClick={() => choose(index + 1)}>
                    <ChevronRight className="size-5" aria-hidden="true" />
                  </Button>
                </div>
              ) : null}
              <p className="sr-only" aria-live="polite">{announce}</p>
            </section>
            <section aria-labelledby="wl-list">
              <SectionTitle id="wl-list" as="h2">{t("inYourWallet")}</SectionTitle>
              <ul className="grid">
                {cards.map((entry, position) => (
                  <li key={entry.key} className="border-t border-border first:border-t-0">
                    <button
                      type="button"
                      aria-current={entry.key === card.key ? "true" : undefined}
                      onClick={() => choose(position)}
                      className="flex min-h-14 w-full items-center gap-3 py-2 text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
                    >
                      <span aria-hidden="true" className={cn("h-7 w-11 shrink-0 rounded", SWATCH[toneOf(entry)])} />
                      <span className="grid min-w-0 flex-1">
                        <span className={cn("text-[15px] font-semibold", entry.key === card.key ? "text-foreground underline decoration-gold underline-offset-4" : "text-foreground")}>{cardName(entry)}</span>
                        <span className="text-[13px] text-muted-foreground"><CardValidity card={entry} /></span>
                      </span>
                      <span className="shrink-0 text-right text-sm font-semibold tabular-nums text-foreground"><CardAmount card={entry} /></span>
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          </div>
          <div className="grid content-start gap-8">
            <div>
              <CardDetail card={card} />
              {(card.kind === "membership" || card.item.state === "active") && (
                <Dialog key={card.key}>
                  <DialogTrigger asChild>
                    <Button variant="outline" className="mt-3 min-h-11">{t("showAtCheckout")}</Button>
                  </DialogTrigger>
                  <DialogContent>
                    <DialogTitle>{cardName(card)}</DialogTitle>
                    <DialogDescription>{name}</DialogDescription>
                    <strong className="py-2 font-serif text-4xl"><CardAmount card={card} /></strong>
                    <p><CardValidity card={card} /></p>
                    <p className="text-sm text-muted-foreground">{t("walletRuleCheckout")}</p>
                  </DialogContent>
                </Dialog>
              )}
            </div>
            <section aria-labelledby="wl-rules">
              <SectionTitle id="wl-rules" as="h2">{t("walletRulesTitle")}</SectionTitle>
              <ul className="grid list-disc gap-1 pl-5 pt-2 text-sm text-foreground">
                <li>{t("walletRuleBranch")}</li>
                <li>{t("walletRuleValid")}</li>
                <li>{t("walletRuleCheckout")}</li>
                <li>{t("walletRulePoints")}</li>
              </ul>
            </section>
          </div>
        </div>
      )}
      {ended.length ? (
        <section aria-labelledby="wl-ended" className="mt-8">
          <SectionTitle id="wl-ended" as="h2">{t("usedAndExpired")}</SectionTitle>
          <ItemList>
            {ended.map((item) => (
              <ItemRow key={item.key} title={<span className="font-medium text-muted-foreground">{item.label}</span>} detail={t(`walletState.${item.state}`)} />
            ))}
          </ItemList>
        </section>
      ) : null}
    </div>
  );
}

const SWATCH: Record<PassTone, string> = {
  member: "bg-[#173252]",
  voucher: "bg-[#164852]",
  package: "bg-[#324d3b]",
  credit: "bg-[#e6d3ab] ring-1 ring-inset ring-black/10",
};

function cardName(card: WalletCard) {
  return card.kind === "membership" ? card.membership.name : card.item.label;
}

function CardAmount({ card }: { card: WalletCard }) {
  const t = useTranslations("Account");
  const locale = useLocale();
  if (card.kind === "membership") return <>{t("percentOff", { percent: card.membership.discountPercent / 100 })}</>;
  const { item } = card;
  if (item.unit === "sessions") return <>{t("sessionsLeft", { count: item.balance })}</>;
  return <>{formatSatang(item.balance, item.currency ?? "THB", locale)}</>;
}

function CardValidity({ card }: { card: WalletCard }) {
  const t = useTranslations("Account");
  const locale = useLocale();
  if (card.kind === "membership") return <>{t("validUntilDate", { date: formatBusinessDate(card.membership.endsOn, locale) })}</>;
  const { item } = card;
  const where = item.branch ? `${item.branch} · ` : "";
  if (item.state !== "active") return <>{where}{t(`walletState.${item.state}`)}</>;
  if (item.expiresAt === null) return <>{where}{t("noExpiry")}</>;
  return (
    <>
      {where}<span className={item.expiringSoon ? "font-semibold text-amber-800 dark:text-amber-300" : undefined}>
        {t(item.expiringSoon ? "endsSoon" : "endsOn", { date: formatResortInstant(lastUsableAt(item.expiresAt), locale) })}
      </span>
    </>
  );
}

function CardFront({ card }: { card: WalletCard }) {
  const t = useTranslations("Account");
  const kindLabel = t(`walletKind.${card.kind}`);
  return (
    <>
      <span className="grid pr-24 font-serif text-[clamp(17px,6.4cqw,24px)] font-semibold leading-tight">
        {card.kind === "membership" ? card.membership.name : resort.name}
        {card.kind !== "membership" ? <small className="mt-1 font-sans text-[clamp(10px,3cqw,11px)] font-bold uppercase tracking-[0.2em]">{kindLabel}</small> : null}
      </span>
      <span className="flex items-end justify-between gap-3">
        <span className="grid min-w-0 gap-0.5">
          <span className="text-[clamp(10px,3cqw,11px)] font-bold uppercase tracking-[0.16em]"><CardValidity card={card} /></span>
          {card.kind !== "membership" && <span className="truncate font-serif text-[clamp(15px,5.6cqw,21px)] font-semibold">{cardName(card)}</span>}
        </span>
        <b className="shrink-0 text-right text-[clamp(20px,8cqw,30px)] font-semibold tabular-nums leading-none"><CardAmount card={card} /></b>
      </span>
    </>
  );
}

function CardBack({ card }: { card: WalletCard }) {
  const t = useTranslations("Account");
  const locale = useLocale();
  const facts: [string, string][] = card.kind === "membership"
    ? [
      [t("validFrom"), formatBusinessDate(card.membership.startsOn, locale)],
      [t("validUntil"), formatBusinessDate(card.membership.endsOn, locale)],
      [t("memberDiscount"), t("percentOff", { percent: card.membership.discountPercent / 100 })],
    ]
    : [
      [t("useAt"), card.item.branch ?? t("amountToConfirm")],
      [t("validUntil"), card.item.expiresAt === null ? t("noExpiry") : formatResortInstant(lastUsableAt(card.item.expiresAt), locale)],
      [t("lastUsed"), card.item.lastUsedAt === null ? t("notUsedYet") : formatResortInstant(card.item.lastUsedAt, locale)],
    ];
  return (
    <>
      <span className="pr-24 font-serif text-[clamp(15px,5.4cqw,20px)] font-semibold">{cardName(card)}</span>
      <dl className="grid gap-1 text-[clamp(11px,3.6cqw,13px)]">
        {facts.map(([label, value]) => (
          <div key={label} className="flex justify-between gap-3 border-t border-current/25 pt-1 first:border-t-0">
            <dt className="opacity-90">{label}</dt>
            <dd className="text-right font-semibold">{value}</dd>
          </div>
        ))}
      </dl>
    </>
  );
}

function CardDetail({ card }: { card: WalletCard }) {
  const t = useTranslations("Account");
  const locale = useLocale();
  const from = useAccountFrom();
  if (card.kind === "membership") {
    const { membership } = card;
    return (
      <section aria-labelledby="wl-detail" data-testid="wallet-detail">
        <SectionTitle id="wl-detail" as="h2">{membership.name}</SectionTitle>
        <dl className="grid">
          <Fact label={t("validFrom")} value={formatBusinessDate(membership.startsOn, locale)} />
          <Fact label={t("validUntil")} value={formatBusinessDate(membership.endsOn, locale)} />
          <Fact label={t("memberDiscount")} value={t("percentOff", { percent: membership.discountPercent / 100 })} />
          {membership.categories.length ? <Fact label={t("appliesTo")} value={membership.categories.join(", ")} /> : null}
        </dl>
        <p className="mt-2 text-sm text-foreground">{t("membershipUse")}</p>
        <Link href={accountHref("points", locale, from)} className="mt-2 inline-flex min-h-11 items-center text-sm font-semibold text-primary hover:underline">{t("pointsHistory")}</Link>
      </section>
    );
  }
  const { item } = card;
  const percent = item.total > 0 ? Math.round((item.balance / item.total) * 100) : null;
  const amount = (value: number) => item.unit === "sessions" ? t("sessions", { count: value }) : formatSatang(value, item.currency ?? "THB", locale);
  return (
    <section aria-labelledby="wl-detail" data-testid="wallet-detail">
      <SectionTitle id="wl-detail" as="h2">{item.label}</SectionTitle>
      <p className="py-2 text-foreground">
        <b className="text-2xl tabular-nums">{amount(item.balance)}</b>{" "}
        {item.total > 0 ? <span className="text-sm text-muted-foreground">{t("ofTotal", { total: amount(item.total) })}</span> : null}
      </p>
      {percent !== null ? (
        <div className="h-2 overflow-hidden rounded-full bg-muted" role="img" aria-label={t("percentLeft", { percent })}>
          <i className="block h-full bg-gold" style={{ width: `${percent}%` }} />
        </div>
      ) : null}
      <dl className="mt-3 grid">
        <Fact label={t("useAt")} value={item.branch ?? t("amountToConfirm")} />
        <Fact label={t("validUntil")} value={item.expiresAt === null ? t("noExpiry") : formatResortInstant(lastUsableAt(item.expiresAt), locale)} />
        <Fact label={t("lastUsed")} value={item.lastUsedAt === null ? t("notUsedYet") : formatResortInstant(item.lastUsedAt, locale)} />
        {item.state !== "active" ? <Fact label={t("state")} value={t(`walletState.${item.state}`)} /> : null}
      </dl>
      <p className="mt-2 text-sm text-foreground">{item.kind === "credit" && item.branch ? t("creditUse", { branch: item.branch }) : t("benefitUse")}</p>
      {item.kind !== "credit" && item.state === "active" ? (
        <Button asChild className="mt-3 min-h-11"><Link href={localizeHref("/services", locale)}>{t("bookWithThis")}</Link></Button>
      ) : null}
    </section>
  );
}

function Fact({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex min-h-11 items-center justify-between gap-3 border-t border-border first:border-t-0">
      <dt className="text-sm text-muted-foreground">{label}</dt>
      <dd className="text-right text-sm font-semibold text-foreground">{value}</dd>
    </div>
  );
}
