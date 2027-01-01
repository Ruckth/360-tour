import { api } from "convex/_generated/api";
import { useQuery } from "convex/react";
import { InlineErrorBoundary } from "@/components/checkout/ErrorBoundary";
import Link from "@/platform/link";
import { usePathname, useSearchParams } from "@/platform/navigation";
import type { AppHref } from "@/platform/href";
import { CircleUserRound, Menu, X } from "lucide-react";
import { useLocale, useTranslations } from "use-intl";
import { useEffect, useRef, useState } from "react";
import { Button, ButtonLink } from "@/components/ui/button";
import { LanguageSwitcher } from "@/components/global/LanguageSwitcher";
import { ThemeToggle } from "@/components/global/ThemeToggle";
import {
  defaultLocale,
  isLocale,
  localizeHref,
  stripLocalePrefix,
} from "@/i18n/routing";
import { accountEntryHref } from "@/lib/account/account-links";
import { resort } from "@/lib/data/resort-config";
import { cn } from "@/lib/utils";

const navLinks = [
  { href: "/#villas", labelKey: "villas" },
  { href: "/experiences", labelKey: "experiences" },
  { href: "/services", labelKey: "services" },
  { href: "/#amenities", labelKey: "amenities" },
  { href: "/#contact", labelKey: "contact" },
] as const;

/** The booking link for a page: villa pages preselect their villa. */
function bookingPathFor(path: string): AppHref {
  const villa = /^\/rooms\/([^/?#]+)\/?$/.exec(path)?.[1];
  return villa ? `/booking?unit=${villa}` : "/booking";
}

/** My trip in the phone menu, behind the same switch as the footer's link: only while it can email a link. */
function MenuTripLink({ href, onClick }: { href: AppHref; onClick: () => void }) {
  const t = useTranslations("Footer");
  const findTrip = useQuery(api.bookings.tripRecovery.status, {});
  return findTrip?.available === true
    ? <Link href={href} onClick={onClick} className="rounded-lg px-3 py-2.5 text-sm font-medium text-foreground transition hover:bg-muted">{t("myTrip")}</Link>
    : null;
}

export function SiteHeader() {
  const t = useTranslations("Nav");
  const a11y = useTranslations("A11y");
  const activeLocale = useLocale();
  const locale = isLocale(activeLocale) ? activeLocale : defaultLocale;
  const pathname = usePathname();
  const search = useSearchParams().toString();
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [scrolled, setScrolled] = useState(false);
  const nav = useRef<HTMLElement>(null);
  const [tall, setTall] = useState(false);
  const path = stripLocalePrefix(pathname);
  const isHome = path === "/";
  // On a villa page, Book keeps that villa selected instead of starting over.
  const bookingHref = localizeHref(bookingPathFor(path), locale);
  const solid = scrolled || !isHome || mobileMenuOpen || tall;
  // The account remembers this page, so "Back to the resort" returns here in the same language.
  const accountHref = accountEntryHref(path, locale, search);
  const onAccount = path === "/account" || path.startsWith("/account/");

  useEffect(() => {
    function onScroll() {
      setScrolled(window.scrollY > 40);
    }
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);

  // Large text puts the buttons on lines of their own. A header that tall would hide too much of the page, so it
  // scrolls away with it.
  useEffect(() => {
    const bar = nav.current;
    if (!bar || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() =>
      setTall(bar.offsetHeight > 7 * parseFloat(getComputedStyle(document.documentElement).fontSize)));
    observer.observe(bar);
    return () => observer.disconnect();
  }, []);

  return (
    <header
      // Below the line that says "No connection". The page moves down with it, except under the home page's photo.
      style={{ top: tall ? undefined : "var(--strip)", marginTop: isHome && !tall ? undefined : "var(--strip)" }}
      className={cn(
        // Pages keep a top space for a header of 4.5rem. This one takes the height it really has, over only that much
        // of the page, so a long name or large text never lies on the first line. On the home page it lies on the photo.
        "z-40 -mb-[4.5rem] shrink-0",
        tall ? "relative" : cn("top-0 transition-colors duration-300", isHome ? "fixed inset-x-0" : "sticky"),
        solid
          ? "border-b border-border bg-background/95 shadow-sm backdrop-blur-md"
          : "bg-transparent",
      )}
    >
      <nav ref={nav} className="mx-auto flex w-full max-w-7xl flex-wrap items-center justify-between px-5 py-3 md:px-8 md:py-4">
        <Link
          href={localizeHref("/", locale)}
          // Its words wrap before the buttons beside it go to a line of their own, which only large text makes them.
          className="flex max-w-fit flex-[1_1_4rem] items-center gap-2"
          onClick={() => setMobileMenuOpen(false)}
        >
          <span
            className={cn(
              // Phones wrap the name: tight lines keep the header low.
              "font-serif text-xl font-semibold leading-6 tracking-tight md:text-2xl md:leading-8",
              solid ? "text-foreground" : "text-white",
            )}
          >
            {resort.name}
          </span>
        </Link>

        <div className="hidden flex-wrap items-center justify-end gap-x-4 gap-y-2 lg:flex xl:gap-x-6">
          {navLinks.map((link) => (
            <Link
              key={link.href}
              href={localizeHref(link.href, locale)}
              className={cn(
                "whitespace-nowrap text-sm font-medium transition-colors",
                solid
                  ? "text-muted-foreground hover:text-foreground"
                  : "text-white/70 hover:text-white",
              )}
            >
              {t(link.labelKey)}
            </Link>
          ))}
          <ButtonLink
            href={bookingHref}
            size="nav"
            variant={solid ? "primary" : "glass"}
          >
            {t("book")}
          </ButtonLink>
          <LanguageSwitcher solid={solid} />
          <ThemeToggle solid={solid} />
          <Link
            href={accountHref}
            aria-label={t("account")}
            aria-current={onAccount ? "page" : undefined}
            data-testid="header-account"
            className={cn(
              "inline-flex size-9 items-center justify-center rounded-full transition-colors pointer-coarse:size-11",
              solid ? "text-foreground hover:bg-muted" : "text-white hover:bg-white/15",
            )}
          >
            <CircleUserRound className="size-5" aria-hidden="true" />
          </Link>
        </div>

        <div className="flex flex-wrap items-center justify-end gap-2 lg:hidden">
          <ButtonLink
            href={bookingHref}
            size="nav"
            variant={solid ? "primary" : "glass"}
            className="hidden sm:inline-flex"
            onClick={() => setMobileMenuOpen(false)}
          >
            {t("book")}
          </ButtonLink>
          <LanguageSwitcher solid={solid} compact />
          <ThemeToggle solid={solid} />
          <Link
            href={accountHref}
            aria-label={t("account")}
            aria-current={onAccount ? "page" : undefined}
            onClick={() => setMobileMenuOpen(false)}
            className={cn("inline-flex size-11 items-center justify-center rounded-full", solid ? "text-foreground" : "text-white")}
          >
            <CircleUserRound className="size-5" aria-hidden="true" />
          </Link>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            onClick={() => setMobileMenuOpen((value) => !value)}
            className={cn(
              "size-11 rounded-full hover:bg-transparent",
              solid ? "text-foreground" : "text-white",
            )}
            aria-label={a11y("toggleMenu")}
            aria-expanded={mobileMenuOpen}
          >
            {mobileMenuOpen ? (
              <X className="h-5 w-5" />
            ) : (
              <Menu className="h-5 w-5" />
            )}
          </Button>
        </div>
      </nav>

      {mobileMenuOpen ? (
        // Over the page, not in it: opening the menu moves nothing. It scrolls in what the screen has left.
        <div className="absolute inset-x-0 top-full max-h-[calc(100dvh-100%)] overflow-y-auto overscroll-contain border-y border-border bg-background shadow-sm lg:hidden">
          <div className="flex flex-col space-y-1 px-5 py-4">
            {navLinks.map((link) => (
              <Link
                key={link.href}
                href={localizeHref(link.href, locale)}
                onClick={() => setMobileMenuOpen(false)}
                className="rounded-lg px-3 py-2.5 text-sm font-medium text-foreground transition hover:bg-muted"
              >
                {t(link.labelKey)}
              </Link>
            ))}
            <InlineErrorBoundary message="" renderFallback={() => null}>
              <MenuTripLink href={localizeHref("/trip", locale)} onClick={() => setMobileMenuOpen(false)} />
            </InlineErrorBoundary>
            <ButtonLink
              href={bookingHref}
              size="nav"
              className="mt-2 w-full justify-center sm:hidden"
              onClick={() => setMobileMenuOpen(false)}
            >
              {t("book")}
            </ButtonLink>
          </div>
        </div>
      ) : null}
    </header>
  );
}
