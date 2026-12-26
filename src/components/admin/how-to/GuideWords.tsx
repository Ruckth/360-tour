import { ChevronRight } from "lucide-react";
import { Fragment, useMemo } from "react";
import type { Guide, GuideLanguage, GuideScreen, GuideStep, Say } from "convex/shared/guides/types";
import { useLocale, useMessages } from "use-intl";
import { adminNavFor } from "@/components/admin/admin-access";
import { useStaffAccess } from "@/components/admin/staff-access";
import { ButtonLink } from "@/components/ui/button";
import { pathOf, whereIs } from "@/guides/where";
import { parts, wordsFrom, type Words } from "@/guides/words";
import { cn } from "@/lib/utils";
import type { Href } from "@/platform/href";
import { GUIDE_TEXT } from "./guide-text";

/** Reads every control's name from the messages this page already has, so a guide costs no extra dictionary. */
export function useScreenWords(): Words {
  const locale = useLocale(), messages = useMessages();
  return useMemo(() => wordsFrom(locale, messages), [locale, messages]);
}

const KEYCAP = "mx-px inline-block rounded-md border border-border bg-background px-1.5 font-semibold leading-snug text-foreground shadow-[0_1px_0_var(--border)]";

/** A sentence of a guide, with each control shown by its name on the screen today. `quiet` is for steps whose turn it isn't. */
export function Sentence({ say, step, words, language, quiet }: { say: Say; step: GuideStep; words: Words; language: GuideLanguage; quiet?: true }) {
  return <>{parts(say[language], step, words).map((part, i) => (part.control ? <b key={i} className={quiet ? "font-semibold text-foreground" : KEYCAP}>{part.text}</b> : <span key={i}>{part.text}</span>))}</>;
}

/** "Stock › Counts", as the menu says it. */
export function Crumbs({ href, screen = "computer", keys, className }: { href: string; screen?: GuideScreen; /** As buttons to press. */ keys?: true; className?: string }) {
  const { icon: Icon } = whereIs(href);
  return (
    <span className={cn("inline-flex min-w-0 flex-wrap items-center gap-x-1 gap-y-1.5", className)}>
      {keys ? null : <Icon aria-hidden className="mr-1 size-4 shrink-0" />}
      {pathOf(href, screen).map((name, i) => (
        <Fragment key={name}>{i ? <ChevronRight aria-hidden className="size-3.5 shrink-0 opacity-60" /> : null}<span className={keys && KEYCAP}>{name}</span></Fragment>
      ))}
    </span>
  );
}

/** The way there as things to press: Menu › Stock › Counts, then Whole branch. */
export function Directions({ guide: { page }, screen, words, language }: { guide: Guide; screen: GuideScreen; words: Words; language: GuideLanguage }) {
  return <span><Crumbs href={page.href} screen={screen} keys />{page.enter ? <> {GUIDE_TEXT.then[language]} <b className={KEYCAP}>{words(page.enter.name, page.enter.starts)}</b></> : null}</span>;
}

/** Whether a page is in this person's menu now. A page that has left the menu, or an address from elsewhere, is not. */
export function useMayOpen() {
  const access = useStaffAccess(), open = useMemo(() => new Set<string>(adminNavFor(access).flatMap((item) => (item.children ?? [item]).map(({ href }) => href))), [access]);
  return (href: string) => open.has(href);
}

/** "Open Counts": the page itself, for people who may open it. */
export function OpenPage({ href, language, variant = "outline", className }: { href: string; language: GuideLanguage; variant?: "outline" | "ghost" | "default"; className?: string }) {
  const { section, sub } = whereIs(href);
  return useMayOpen()(href) ? <ButtonLink href={href as Href} size="sm" variant={variant} className={className}>{GUIDE_TEXT.open[language]} {sub ?? section}</ButtonLink> : null;
}
