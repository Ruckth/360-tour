import { api } from "convex/_generated/api";
import { useMutation, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { FileDown, Link2Off } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { decimalsOf, exactDifference } from "convex/shared/healthResults";
import { createTranslator } from "use-intl";
import { ResortHelpLinks } from "@/components/global/ResortHelpLinks";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import type { Locale } from "@/i18n/routing";
import type { HealthMessages } from "@/lib/health-messages";
import { printOnlyCss } from "@/lib/print-only-css";
import { formatDate } from "@/shared/format/dates";

type Page = Extract<FunctionReturnType<typeof api.visits.resultPage.byToken>, { state: "results" }>;
type Result = Page["results"][number];

const PRINT_CSS = printOnlyCss(".guest-results", { page: "margin: 12mm;", box: "border: 0 !important;", extra: ".guest-results * { background: transparent !important; }" });

/**
 * The results a customer was given a link to: each number with the range the lab printed, the change
 * since the result before and their goal, and the doctor's summary as written. It never says what a
 * number means.
 */
export function GuestResults({ token, locale, messages }: { token: string; locale: Locale; messages: HealthMessages }) {
  const view = useQuery(api.visits.resultPage.byToken, { token });
  const markOpened = useMutation(api.visits.resultPage.markOpened);
  const expiresAt = view?.state === "results" ? view.expiresAt : null;
  // The server is not asked again on its own, so an open page closes itself when the link runs out.
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (expiresAt === null) return;
    // A timer holds at most about 24 days: check again after that.
    const timer = window.setTimeout(() => setNow(Date.now()), Math.max(0, Math.min(expiresAt - Date.now(), 2_000_000_000)));
    return () => window.clearTimeout(timer);
  }, [expiresAt, now]);
  const state = view === undefined ? "loading" : view.state === "results" && now < view.expiresAt ? "results" : "unavailable";
  const opened = state === "results";
  useEffect(() => {
    if (opened) markOpened({ token }).catch(() => undefined);
  }, [opened, token, markOpened]);
  const t = useMemo(() => createTranslator({ locale, messages, namespace: "HealthResults" }), [locale, messages]);
  return (
    <div data-testid="guest-results" data-state={state} lang={locale} className="mx-auto w-full max-w-md px-4 pb-16 pt-24 sm:pt-28">
      {view === undefined ? (
        <div role="status" className="grid gap-3"><span className="sr-only">{t("loading")}</span><Skeleton className="h-8 w-2/3" /><Skeleton className="h-40 w-full" /></div>
      ) : view.state === "unavailable" || state === "unavailable" ? (
        <>
        <section className="rounded-2xl border border-border bg-card p-6 text-center">
          <Link2Off aria-hidden className="mx-auto size-7 text-gold" />
          <h1 className="mt-4 font-serif text-2xl font-semibold">{t("unavailableTitle")}</h1>
          <p className="mt-3 text-sm text-muted-foreground">{t("unavailableCopy")}</p>
        </section>
        <ResortHelpLinks
          testId="results-help-links"
          words={(phone) => ({ title: t("helpTitle"), chat: t("chat"), whatsapp: t("whatsapp"), line: t("line"), email: t("email"), call: t("call", { phone }) })}
        />
        </>
      ) : (
        <>
          <style>{PRINT_CSS}</style>
          <Results view={view} t={t} locale={locale} />
        </>
      )}
    </div>
  );
}

type Translate = ReturnType<typeof createTranslator<HealthMessages, "HealthResults">>;

function Results({ view, t, locale }: { view: Page; t: Translate; locale: Locale }) {
  const date = (value: string | number) => formatDate(value, { locale });
  // With the digits the result was entered or read with: nothing is rounded.
  const figure = (value: number) => new Intl.NumberFormat(locale, { minimumFractionDigits: decimalsOf(value), maximumFractionDigits: decimalsOf(value) }).format(value);
  const shown = (value: number | string) => typeof value === "number" ? figure(value) : value;
  // The newest of each kind, compared with the one before it, when that was shared too.
  const groups = (["vitals", "scan", "lab"] as const).flatMap((kind) => {
    const [latest, ...older] = view.results.filter((result) => result.kind === kind);
    return latest ? [{ kind, latest, older }] : [];
  });
  const before = (older: Result[], key: string) => {
    for (const result of older) {
      const value = result.values.find((row) => row.key === key)?.value;
      if (typeof value === "number") return { value, date: result.date };
    }
    return null;
  };
  const range = ({ low, high }: Result["values"][number]) =>
    low !== undefined && high !== undefined ? t("labRange", { range: `${shown(low)}–${shown(high)}` })
      : low !== undefined ? t("labFrom", { value: shown(low) }) : high !== undefined ? t("labUpTo", { value: shown(high) }) : null;
  const expires = date(view.expiresAt);
  return (
    <article aria-labelledby="guest-results-title" className="guest-results grid gap-5 rounded-2xl border border-border bg-card p-5 text-card-foreground shadow-sm">
      <header>
        <p className="text-xs font-semibold uppercase tracking-[0.18em] text-gold-text">{view.businessName}</p>
        <h1 id="guest-results-title" className="mt-2 font-serif text-3xl font-semibold">{t("pageTitle")}</h1>
      </header>
      {view.review ? (
        <section className="grid gap-2">
          <h2 className="text-base font-semibold">{t("summary")} · {date(view.review.date)}</h2>
          <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{view.review.summary}</p>
          {view.review.nextCheckMonths ? <p className="text-sm font-medium">{t("nextCheck", { months: view.review.nextCheckMonths })}</p> : null}
        </section>
      ) : null}
      {groups.map(({ kind, latest, older }) => (
        <section key={kind} className="grid gap-1">
          <h2 className="text-base font-semibold">{t(kind)} · {date(latest.date)}</h2>
          <ul className="divide-y divide-border">
            {latest.values.map((row) => {
              const was = before(older, row.key);
              const difference = was && typeof row.value === "number" ? exactDifference(row.value, was.value) : null;
              const goal = kind === "lab" ? undefined : view.goals.find((item) => item.metric === row.key);
              const notes = [
                range(row),
                difference === null ? null : difference === 0 ? t("same", { date: date(was!.date) })
                  : t(difference < 0 ? "lower" : "higher", { difference: figure(Math.abs(difference)), date: date(was!.date) }),
                goal ? t("goal", { value: figure(goal.target) }) : null,
              ].filter(Boolean);
              return (
                <li key={row.key} className="flex flex-wrap items-baseline justify-between gap-x-3 py-2 text-sm">
                  {/* A lab's test keeps the name printed on its report. */}
                  <span className="min-w-0 [overflow-wrap:anywhere]">{kind === "lab" ? row.label : t(`metric.${row.key}` as "metric.weight")}</span>
                  <span className="font-semibold tabular-nums">{shown(row.value)} <small className="font-normal">{row.unit}</small></span>
                  {notes.length ? <span className="w-full text-xs text-muted-foreground">{notes.join(" · ")}</span> : null}
                </li>
              );
            })}
          </ul>
        </section>
      ))}
      <p className="text-sm text-muted-foreground">{t("note")}</p>
      <div data-screen-only className="grid gap-2">
        <Button type="button" variant="outline" className="min-h-11" onClick={() => window.print()}><FileDown aria-hidden className="size-4" />{t("savePdf")}</Button>
        <p className="text-center text-xs text-muted-foreground">{t("expires", { date: expires })}</p>
      </div>
    </article>
  );
}
