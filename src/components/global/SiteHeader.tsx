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

  // Large text puts the buttons on lines of their own. A header that tall would hide the page's title, so it
  // scrolls away with the page, over only as much of the page's top space as the normal header covers.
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
      className={cn(
        "z-40 flex max-h-dvh flex-col",
        tall ? "relative -mb-16 shrink-0" : "fixed inset-x-0 top-0 transition-all duration-300",
        solid
          ? "border-b border-border bg-background/95 shadow-sm backdrop-blur-md"
          : "bg-transparent",
      )}
    >
      <nav ref={nav} className="mx-auto flex w-full max-w-7xl shrink-0 flex-wrap items-center justify-between px-5 py-3 md:px-8 md:py-4">
        <Link
          href={localizeHref("/", locale)}
          // Its words wrap before the buttons beside it go to a line of their own, which only large text makes them.
          className="flex max-w-fit flex-[1_1_4rem] items-center gap-2"
          onClick={() => setMobileMenuOpen(false)}
        >
          <span
            className={cn(
              // Phones wrap the name: two lines this tight keep the header clear of the page's first line.
              "font-serif text-xl font-semibold leading-6 tracking-tight md:text-2xl md:leading-8",
              solid ? "text-foreground" : "text-white",
            )}
          >
            {resort.name}
          </span>
        </Link>

        <div className="hidden items-center gap-4 lg:flex xl:gap-6">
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
              "h-9 w-9 rounded-full hover:bg-transparent",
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
        <div className="min-h-0 overflow-y-auto overscroll-contain border-t border-border bg-background/98 backdrop-blur-md lg:hidden">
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
