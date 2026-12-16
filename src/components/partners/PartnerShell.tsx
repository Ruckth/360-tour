import { SignIn, useAuth, useUser } from "@clerk/tanstack-react-start";
import { api } from "convex/_generated/api";
import { useConvexAuth, useMutation, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { PARTNER_TERMS_VERSION, thaiBank } from "convex/shared/partnerPayout";
import { ChartColumn, Circle, CircleCheck, QrCode, Settings, Users, Wallet } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useTranslations } from "use-intl";
import { Notice } from "@/components/account/AccountParts";
import { Button } from "@/components/ui/button";
import { Row } from "@/components/ui/layout/row";
import { MoreMenu } from "@/components/ui/more-menu";
import { Spinner } from "@/components/ui/spinner";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { cn } from "@/lib/utils";
import Image from "@/platform/image";
import Link from "@/platform/link";
import { usePathname, useSearchParams } from "@/platform/navigation";
import { errorText, refusalData } from "@/shared/format/errors";
import { PayoutForm, TaxForm, type PartnerMe } from "./PartnerSetupForms";
import { forgetPartnerInvite, PARTNER_LOCALES, peekPartnerInvite, rememberPartnerLocale, type PartnerLocale } from "./partner-locale";

/**
 * The partner portal's frame. In order: the switch (off → "Not available"), Clerk
 * sign-in (returning to this page), linking the sign-in to a partner (an invite token kept by the join
 * page, or a verified email or phone the resort has on file), the first-visit checklist (terms, payout,
 * tax), then the header, the side nav (≥ md) or bottom nav (phones) and the page. Every read below the
 * gate is the signed-in partner's own; nothing here names a partner id.
 */

type Props = { locale: PartnerLocale; onLocaleChange: (locale: PartnerLocale) => void; children: ReactNode };
type Status = FunctionReturnType<typeof api.auth.partners.status>;

const NAV = [
  { key: "home", href: "/partners", icon: QrCode },
  { key: "earnings", href: "/partners/earnings", icon: ChartColumn },
  { key: "customers", href: "/partners/customers", icon: Users },
  { key: "settings", href: "/partners/settings", icon: Settings },
  { key: "payouts", href: "/partners/payouts", icon: Wallet },
] as const;

export function PartnerShell({ locale, onLocaleChange, children }: Props) {
  const available = useQuery(api.auth.partners.available, {});
  const { isLoading, isAuthenticated } = useConvexAuth();
  if (available === undefined || isLoading) return <Loading />;
  if (!available) return <NotAvailable locale={locale} onLocaleChange={onLocaleChange} />;
  if (!isAuthenticated) return <PartnerSignIn locale={locale} onLocaleChange={onLocaleChange} />;
  return <PartnerSession locale={locale} onLocaleChange={onLocaleChange}>{children}</PartnerSession>;
}

function Loading() {
  const t = useTranslations("Partners.shell");
  return (
    <div className="flex min-h-dvh items-center justify-center" role="status">
      <Spinner className="size-6 text-gold motion-reduce:animate-none" aria-hidden />
      <span className="sr-only">{t("loading")}</span>
    </div>
  );
}

function Brand() {
  const t = useTranslations("Partners.shell");
  return (
    <>
      <Image src="/favicon.svg" alt="" width={28} height={28} className="size-7 shrink-0 rounded-md" />
      <p className="min-w-0 truncate text-sm font-semibold">
        {t("brand")} <span className="font-normal text-muted-foreground">{t("title")}</span>
      </p>
    </>
  );
}

function LanguageSwitch({ locale, onChange }: { locale: PartnerLocale; onChange: (locale: PartnerLocale) => void }) {
  const t = useTranslations("Partners.shell");
  return (
    <ToggleGroup variant="segmented" tone="subtle" sizing="fit" aria-label={t("languageLabel")} value={locale} onValueChange={onChange}>
      {PARTNER_LOCALES.map((option) => <ToggleGroupItem key={option} value={option} lang={option}>{t(`languages.${option}`)}</ToggleGroupItem>)}
    </ToggleGroup>
  );
}

/** Signed-out and unlinked pages: the brand, the language switch and one column of content. */
function PlainPage({ locale, onLocaleChange, children }: Omit<Props, "children"> & { children: ReactNode }) {
  const choose = (next: PartnerLocale) => {
    rememberPartnerLocale(next);
    onLocaleChange(next);
  };
  return (
    <div className="min-h-dvh">
      <header className="mx-auto flex max-w-md flex-wrap items-center gap-2.5 px-4 py-3">
        <Brand />
        <div className="ms-auto"><LanguageSwitch locale={locale} onChange={choose} /></div>
      </header>
      <main className="mx-auto grid max-w-md gap-4 px-4 pb-16 pt-6">{children}</main>
    </div>
  );
}

function NotAvailable(props: Omit<Props, "children">) {
  const t = useTranslations("Partners.shell");
  return (
    <PlainPage {...props}>
      <h1 className="text-xl font-semibold">{t("unavailableTitle")}</h1>
      <p className="text-sm text-muted-foreground">{t("unavailableBody")}</p>
    </PlainPage>
  );
}

/** Clerk's sign-in, returning to this exact portal page. Sign-in methods (LINE, SMS, email) are Clerk settings. */
function PartnerSignIn(props: Omit<Props, "children">) {
  const t = useTranslations("Partners.shell");
  const pathname = usePathname();
  const search = useSearchParams().toString();
  const here = pathname + (search ? `?${search}` : "");
  return (
    <PlainPage {...props}>
      <h1 className="text-xl font-semibold">{t("signInTitle")}</h1>
      <p className="text-sm text-muted-foreground">{t("signInIntro")}</p>
      <div className="min-w-0" data-testid="partner-sign-in">
        <SignIn routing="hash" withSignUp forceRedirectUrl={here} signUpForceRedirectUrl={here} />
      </div>
    </PlainPage>
  );
}

function useSignOut() {
  const { signOut } = useAuth();
  const [failed, setFailed] = useState(false);
  const leave = async () => {
    setFailed(false);
    try {
      await signOut();
    } catch {
      setFailed(true);
    }
  };
  return { failed, leave };
}

function PartnerSession({ locale, onLocaleChange, children }: Props) {
  const status = useQuery(api.auth.partners.status, {});
  const claim = useMutation(api.auth.partners.claim);
  // An invite token the join page kept in this tab. It links only once this sign-in confirms, so a
  // link opened in someone else's signed-in browser binds nothing; signing out keeps it for the next sign-in.
  const [invite, setInvite] = useState(peekPartnerInvite);
  const preview = useQuery(api.auth.partners.invitePreview, invite && status?.state === "unlinked" ? { token: invite } : "skip");
  const [linking, setLinking] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const inviteFailed = Boolean(invite) && preview?.valid === false;
  // Nothing to confirm once linked, or when the link no longer works (its reason stays on screen).
  if (invite && (status?.state === "linked" || inviteFailed)) {
    forgetPartnerInvite();
    setInvite(null);
    if (inviteFailed) setFailure("invite_invalid");
  }

  async function link(token: string | null) {
    setLinking(true);
    setFailure(null);
    try {
      await claim(token ? { token } : {});
    } catch (err) {
      setFailure(claimFailure(err));
    } finally {
      if (token) {
        forgetPartnerInvite();
        setInvite(null);
      }
      setLinking(false);
    }
  }

  if (status === undefined || (invite && status.state === "unlinked" && preview === undefined)) return <Loading />;
  if (status.state === "linked") return <PartnerApp locale={locale} onLocaleChange={onLocaleChange}>{children}</PartnerApp>;
  const inviting = invite && preview?.valid ? preview.partnerName ?? "" : null;
  return (
    <PlainPage locale={locale} onLocaleChange={onLocaleChange}>
      <LinkPanel status={status} inviting={inviting} failure={failure} linking={linking}
        onLink={() => void link(inviting === null ? null : invite)} />
    </PlainPage>
  );
}

function claimFailure(err: unknown) {
  const reason = refusalData(err)?.reason;
  return typeof reason === "string" ? reason : "error";
}

/** The sign-in as its owner knows it: email, else phone, else username. */
function useSignInLabel() {
  const { user } = useUser();
  return user?.primaryEmailAddress?.emailAddress ?? user?.primaryPhoneNumber?.phoneNumber ?? user?.username ?? null;
}

/**
 * Why this sign-in isn't linked, or the question before it links: to the partner a waiting invite names
 * (`inviting`), or to the one its verified email or phone matches. Link and Sign out either way.
 */
function LinkPanel({ status, inviting, failure, linking, onLink }: {
  status: Status; inviting: string | null; failure: string | null; linking: boolean; onLink: () => void;
}) {
  const t = useTranslations("Partners.shell");
  const who = useSignInLabel();
  const { failed, leave } = useSignOut();
  const claimable = inviting !== null || status.reason === "claimable";
  const message = failure ? t(`reasons.${failure}`)
    : inviting !== null ? (who ? t("confirmLink", { who, name: inviting }) : t("confirmLinkAnyone", { name: inviting }))
    : claimable ? t("linkClaimable", { name: status.partnerName ?? "" })
    : status.reason ? t(`reasons.${status.reason}`) : null;
  return (
    <section aria-labelledby="partner-link-title" className="grid gap-3">
      <h1 id="partner-link-title" className="text-xl font-semibold">{t("linkTitle")}</h1>
      {linking ? <p role="status" className="text-sm text-muted-foreground">{t("linking")}</p>
        : message ? <Notice tone={claimable && !failure ? "info" : "warn"} role="status">{message}</Notice> : null}
      <div className="flex flex-wrap gap-2">
        {claimable ? <Button size="sm" disabled={linking} onClick={onLink}>{linking ? t("linking") : t("linkButton")}</Button> : null}
        <Button size="sm" variant="outline" onClick={() => void leave()}>{t("signOut")}</Button>
      </div>
      {failed ? <p role="alert" className="text-sm text-destructive">{t("signOutFailed")}</p> : null}
    </section>
  );
}

const initialsOf = (name: string) =>
  name.trim().split(/\s+/).slice(0, 2).map((word) => Array.from(word)[0] ?? "").join("").toUpperCase();

function PartnerApp({ locale, onLocaleChange, children }: Props) {
  const t = useTranslations("Partners.shell");
  const pathname = usePathname();
  const me = useQuery(api.marketing.partnerProfiles.me, {});
  const saveLocale = useMutation(api.marketing.partnerProfiles.setLocale);
  const { failed, leave } = useSignOut();

  // The partner's saved language wins over this browser's cookie when the portal opens. Only then: after
  // that the switch decides, so a save still on its way can't flip the page back to the old language.
  const savedApplied = useRef(false);
  useEffect(() => {
    if (me === undefined || savedApplied.current) return;
    savedApplied.current = true;
    if (me.locale && me.locale !== locale) {
      rememberPartnerLocale(me.locale);
      onLocaleChange(me.locale);
    }
  }, [me, locale, onLocaleChange]);

  if (me === undefined) return <Loading />;
  const choose = (next: PartnerLocale) => {
    rememberPartnerLocale(next);
    saveLocale({ locale: next }).catch(() => undefined);
    onLocaleChange(next);
  };
  const current = NAV.findLast((item) => pathname === item.href || pathname.startsWith(`${item.href}/`))?.key;
  const needsTerms = me.needs.includes("terms");

  return (
    <div className="min-h-dvh bg-background">
      <header className="sticky top-0 z-30 border-b border-border bg-background/95 backdrop-blur-md">
        <div className="mx-auto flex h-14 max-w-5xl items-center gap-2.5 px-4">
          <Brand />
          <span aria-hidden="true" className="ms-auto grid size-8 shrink-0 place-items-center rounded-full bg-navy text-xs font-semibold text-gold">
            {initialsOf(me.name)}
          </span>
          <MoreMenu
            label={t("menuLabel")}
            items={[
              ...PARTNER_LOCALES.map((option) => ({
                label: t(`languages.${option}`), group: t("languageLabel"), checked: option === locale, onSelect: () => choose(option),
              })),
              { label: t("signOut"), destructive: true, onSelect: () => void leave() },
            ]}
          />
        </div>
      </header>
      <div className="mx-auto flex max-w-5xl">
        <nav aria-label={t("navLabel")} className="hidden w-48 shrink-0 border-e border-border p-3 md:block">
          <ul className="grid gap-1">
            {NAV.map(({ key, href, icon: Icon }) => (
              <li key={key}>
                <Link href={href} aria-current={current === key ? "page" : undefined}
                  className={cn("flex min-h-10 items-center gap-2.5 rounded-md px-3 text-sm font-medium",
                    current === key ? "bg-muted text-foreground" : "text-muted-foreground hover:bg-muted/60 hover:text-foreground")}>
                  <Icon className="size-4" aria-hidden="true" />
                  {t(`nav.${key}`)}
                </Link>
              </li>
            ))}
          </ul>
        </nav>
        <main className="grid min-w-0 flex-1 content-start gap-5 px-4 pb-[calc(5.5rem+env(safe-area-inset-bottom,0px))] pt-4 md:pb-10">
          {failed ? <p role="alert" className="text-sm text-destructive">{t("signOutFailed")}</p> : null}
          {me.needs.length ? <SetupChecklist me={me} /> : null}
          {needsTerms ? null : children}
        </main>
      </div>
      <nav aria-label={t("navLabel")}
        className="fixed inset-x-0 bottom-0 z-40 border-t border-border bg-background/95 pb-[env(safe-area-inset-bottom,0px)] backdrop-blur-md md:hidden">
        <ul className="mx-auto grid max-w-lg grid-cols-5">
          {NAV.map(({ key, href, icon: Icon }) => (
            <li key={key}>
              <Link href={href} aria-current={current === key ? "page" : undefined}
                className={cn("flex min-h-14 flex-col items-center justify-center gap-0.5 px-1 text-[11px] font-semibold leading-tight",
                  current === key ? "text-foreground" : "text-muted-foreground")}>
                <Icon className={cn("size-5", current === key && "text-gold-text")} aria-hidden="true" />
                <span className="max-w-full truncate">{t(`nav.${key}`)}</span>
              </Link>
            </li>
          ))}
        </ul>
      </nav>
    </div>
  );
}

const STEPS = ["terms", "payout", "tax"] as const;
type Step = (typeof STEPS)[number];

/** Terms first (the rest of the portal waits for it), then payout and tax, each opening its form in place. */
function SetupChecklist({ me }: { me: PartnerMe }) {
  const t = useTranslations("Partners");
  const [open, setOpen] = useState<Step | null>(me.needs[0] ?? null);
  const close = () => setOpen(null);
  const summary: Record<Step, string | null> = {
    terms: null,
    payout: !me.payout ? null
      : me.payout.kind === "promptpay" ? `${t("shell.setup.methods.promptpay")} ${me.payout.id}`
      : me.payout.kind === "bank" ? `${thaiBank(me.payout.bank)?.short ?? me.payout.bank} ${me.payout.accountNo}`
      : `Wise ${me.payout.email}`,
    tax: me.tax ? [t(`shell.setup.payees.${me.tax.payee}`), me.tax.taxId].filter(Boolean).join(" · ") : null,
  };
  const forms: Record<Step, ReactNode> = {
    terms: <TermsStep />,
    payout: <PayoutForm current={me.payout} onDone={close} />,
    tax: <TaxForm current={me.tax} onDone={close} />,
  };
  return (
    <section aria-labelledby="partner-setup-title" className="grid gap-2">
      <h2 id="partner-setup-title" className="text-base font-semibold">{t("shell.setup.title")}</h2>
      {me.needs.includes("terms") ? <Notice>{t("terms.required")}</Notice> : null}
      <ul className="divide-y divide-border rounded-lg border border-border" data-testid="partner-setup">
        {STEPS.map((step) => {
          const done = !me.needs.includes(step);
          const Icon = done ? CircleCheck : Circle;
          return (
            <Row
              key={step}
              leading={<Icon className={cn("size-5", done ? "text-emerald-600" : "text-muted-foreground")} aria-hidden="true" />}
              title={t(`shell.setup.${step}`)}
              subtitle={done ? summary[step] ?? t("shell.setup.done") : t(`shell.setup.${step}Detail`)}
              onClick={() => setOpen(open === step ? null : step)}
              open={open === step}
              disabled={step === "terms" && done}
              detail={forms[step]}
            />
          );
        })}
      </ul>
    </section>
  );
}

/** The accept-terms step. PR7 replaces the placeholder with the programme's terms. */
function TermsStep() {
  const t = useTranslations("Partners");
  const accept = useMutation(api.marketing.partnerProfiles.acceptTerms);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function submit() {
    setPending(true);
    setError(null);
    try {
      await accept({ termsVersion: PARTNER_TERMS_VERSION });
    } catch (err) {
      setError(errorText(err, t("shell.reasons.error")));
    } finally {
      setPending(false);
    }
  }
  return (
    <div className="grid gap-3 pb-1 pt-2">
      <h3 className="text-sm font-semibold">{t("terms.title")}</h3>
      <p className="text-sm leading-relaxed text-muted-foreground" data-testid="partner-terms-text">{t("terms.placeholder")}</p>
      {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
      <Button size="sm" className="justify-self-start" disabled={pending} onClick={() => void submit()}>
        {pending ? t("terms.accepting") : t("terms.accept")}
      </Button>
    </div>
  );
}
