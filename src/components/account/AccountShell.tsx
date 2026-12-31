import { useConvexAuth } from "convex/react";
import { CalendarDays, ChevronLeft, Gift, House, Settings, Sparkles, WalletCards } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { localizeHref } from "@/i18n/routing";
import { ACCOUNT_SECTIONS, accountHref, sectionForPath, shopReturnHref, safeReturnPath, type AccountSection } from "@/lib/account/account-links";
import { dropDraft } from "@/lib/booking/drop-draft";
import { dropNextVilla } from "@/lib/booking/next-villa";
import { cn } from "@/lib/utils";
import { SignIn, useAuth } from "@clerk/tanstack-react-start";
import { useLocale, useTranslations } from "use-intl";
import Link from "@/platform/link";
import { usePathname, useRouter, useSearchParams } from "@/platform/navigation";
import { useMyInvite } from "./use-my-invite";

const ICONS: Record<AccountSection, typeof House> = {
  overview: House,
  bookings: CalendarDays,
  points: Sparkles,
  invite: Gift,
  wallet: WalletCards,
  settings: Settings,
};

/** The shop page the guest came from (`?from=`), carried between account sections. */
export function useAccountFrom() {
  return useSearchParams().get("from") ?? undefined;
}

/**
 * Account chrome and the sign-in gate. Private reads live in the section views, below this gate,
 * so a signed-out visitor never subscribes to them. Signing out leaves for the shop with `replace`,
 * and a page restored from the back-forward cache reloads, so Back cannot redisplay private details.
 */
export function AccountShell({ children }: { children: ReactNode }) {
  const t = useTranslations("Account");
  const locale = useLocale();
  const pathname = usePathname();
  const from = useAccountFrom();
  const { isLoading, isAuthenticated } = useConvexAuth();

  useEffect(() => {
    function onPageShow(event: PageTransitionEvent) {
      if (event.persisted) window.location.reload();
    }
    window.addEventListener("pageshow", onPageShow);
    return () => window.removeEventListener("pageshow", onPageShow);
  }, []);

  if (isLoading) {
    return (
      <div className="mx-auto flex min-h-[60vh] max-w-5xl items-center justify-center px-4 pt-24" role="status">
        <Spinner className="size-6 text-gold" aria-hidden />
        <span className="sr-only">{t("loading")}</span>
      </div>
    );
  }
  if (!isAuthenticated) return <AccountSignIn />;
  return <SignedInShell locale={locale} pathname={pathname} from={from}>{children}</SignedInShell>;
}

/** Below the sign-in gate, so a signed-out visitor reads nothing (the invite switch included). */
function SignedInShell({ locale, pathname, from, children }: { locale: string; pathname: string; from?: string; children: ReactNode }) {
  const t = useTranslations("Account");
  // The Invite friends tab exists only while guest invites are on (and hides if the read fails).
  const invite = useMyInvite();
  const sections = ACCOUNT_SECTIONS.filter((section) => section !== "invite" || invite?.enabled === true);
  const current = sectionForPath(pathname);
  return (
    <div className="mx-auto w-full max-w-5xl px-4 pb-[calc(5.5rem+env(safe-area-inset-bottom,0px))] pt-20 sm:px-6 md:pb-16 md:pt-24">
      <div className="mb-4 flex min-h-11 items-center justify-between gap-3">
        <Link
          href={shopReturnHref(from, locale)}
          className="inline-flex min-h-11 items-center gap-1 rounded-md text-sm font-medium text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
        >
          <ChevronLeft className="size-4" aria-hidden="true" />
          {t("backToShop")}
        </Link>
        <SignOutButton />
      </div>
      <nav aria-label={t("sectionsLabel")} className="mb-6 hidden border-b border-border md:block">
        <ul className="flex gap-1">
          {sections.map((section) => (
            <li key={section}>
              <Link
                href={accountHref(section, locale, from)}
                aria-current={current === section ? "page" : undefined}
                className={cn(
                  "inline-flex min-h-11 items-center border-b-2 px-3 text-sm font-semibold transition-colors",
                  current === section ? "border-gold text-foreground" : "border-transparent text-muted-foreground hover:text-foreground",
                )}
              >
                {t(`sections.${section}`)}
              </Link>
            </li>
          ))}
        </ul>
      </nav>
      {children}
      <nav
        aria-label={t("sectionsLabel")}
        className="fixed inset-x-0 bottom-0 z-40 border-t border-border bg-background/95 pb-[env(safe-area-inset-bottom,0px)] backdrop-blur-md md:hidden"
      >
        <ul className={cn("mx-auto grid max-w-lg", sections.length > 5 ? "grid-cols-6" : "grid-cols-5")}>
          {sections.map((section) => {
            const Icon = ICONS[section];
            const on = current === section;
            return (
              <li key={section}>
                <Link
                  href={accountHref(section, locale, from)}
                  aria-current={on ? "page" : undefined}
                  className={cn(
                    "flex min-h-14 flex-col items-center justify-center gap-0.5 px-1 text-[11px] font-semibold leading-tight",
                    on ? "text-foreground" : "text-muted-foreground",
                  )}
                >
                  <Icon className={cn("size-5", on && "text-gold-text")} aria-hidden="true" />
                  <span className="max-w-full truncate">{t(`tabs.${section}`)}</span>
                </Link>
              </li>
            );
          })}
        </ul>
      </nav>
    </div>
  );
}

export function SignOutButton({ className }: { className?: string }) {
  const t = useTranslations("Account");
  const locale = useLocale();
  const from = useAccountFrom();
  const router = useRouter();
  const { signOut } = useAuth();
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);

  async function leave() {
    setPending(true);
    setFailed(false);
    try {
      // A shared browser: the next guest finds no booking form filled in.
      dropDraft();
      dropNextVilla();
      await signOut();
      router.replace(shopReturnHref(from, locale));
    } catch {
      setFailed(true);
      setPending(false);
    }
  }

  return (
    <span className={cn("inline-flex items-center gap-2", className)}>
      {failed ? <span role="alert" className="text-sm text-destructive">{t("signOutFailed")}</span> : null}
      <Button type="button" variant="outline" size="sm" className="min-h-11" disabled={pending} onClick={() => void leave()}>
        {pending ? t("signingOut") : t("signOut")}
      </Button>
    </span>
  );
}

/** Clerk's sign-in, returning to this exact localized account URL; the surrounding copy follows the shop language. */
function AccountSignIn() {
  const t = useTranslations("Account");
  const locale = useLocale();
  const pathname = usePathname();
  const params = useSearchParams();
  const from = useAccountFrom();
  const redirect = new URLSearchParams();
  const shop = safeReturnPath(from);
  const back = params.get("back");
  if (shop) redirect.set("from", shop);
  if (back && ACCOUNT_SECTIONS.some(section => section === back)) redirect.set("back", back);
  const search = redirect.toString();
  const here = localizeHref(pathname + (search ? `?${search}` : ""), locale);

  return (
    <div className="mx-auto grid w-full max-w-5xl gap-8 px-4 pb-16 pt-24 md:grid-cols-[minmax(0,1fr)_auto] md:items-start md:pt-28">
      <div className="grid max-w-md gap-3">
        <p className="text-xs font-bold uppercase tracking-[0.18em] text-gold-text">{t("eyebrow")}</p>
        <h1 className="font-serif text-3xl font-semibold text-foreground md:text-4xl">{t("signInTitle")}</h1>
        <p className="text-sm leading-relaxed text-muted-foreground">{t("signInIntro")}</p>
        <ul className="grid gap-1 text-sm text-foreground">
          <li>{t("signInBenefitBookings")}</li>
          <li>{t("signInBenefitPoints")}</li>
          <li>{t("signInBenefitSettings")}</li>
        </ul>
        <p className="text-xs leading-relaxed text-muted-foreground">{t("signInBookingLinkNote")}</p>
        <Link href={shopReturnHref(from, locale)} className="mt-2 inline-flex min-h-11 items-center gap-1 text-sm font-medium text-primary hover:underline">
          <ChevronLeft className="size-4" aria-hidden="true" />
          {t("backToShop")}
        </Link>
      </div>
      <div className="min-w-0" data-testid="account-sign-in">
        <SignIn routing="hash" withSignUp forceRedirectUrl={here} signUpForceRedirectUrl={here} />
      </div>
    </div>
  );
}
