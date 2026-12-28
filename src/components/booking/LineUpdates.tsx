import { api } from "convex/_generated/api";
import { useMutation, useQuery } from "convex/react";
import { ConvexError } from "convex/values";
import { MessageCircle } from "lucide-react";
import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { useLocale, useTranslations } from "use-intl";
import { InlineErrorBoundary } from "@/components/checkout/ErrorBoundary";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import type { Locale } from "@/i18n/routing";
import { cn } from "@/lib/utils";

// Only a guest who presses the button needs it: the page doesn't wait for it.
const QrCode = lazy(() => import("@/components/ui/qr-code").then((module) => ({ default: module.QrCode })));

/** What shows the server that this is the booking's own page. */
export type LinePage = { bookingId: string; accessToken: string } | { token: string };

/**
 * Get updates on LINE, on the success page and My trip. It takes no room until the server says this booking
 * offers it, and pressing it is the guest's yes: LINE opens with a one-time code typed, which they send.
 */
export function LineUpdates({ page, className }: { page: LinePage; className?: string }) {
  return (
    // A page is complete without it: should the question fail, it stays away.
    <InlineErrorBoundary message="" renderFallback={() => null}>
      <Offered page={page} className={className} />
    </InlineErrorBoundary>
  );
}

function Offered({ page, className }: { page: LinePage; className?: string }) {
  const offer = useQuery(api.notifications.lineGuest.offer, { page });
  if (typeof offer?.linked !== "boolean") return null;
  return <LineCard page={page} linked={offer.linked} linkedAt={offer.linkedAt} className={className} />;
}

function LineCard({ page, linked, linkedAt, className }: { page: LinePage; linked: boolean; linkedAt: number | null; className?: string }) {
  const t = useTranslations("Stay.line");
  const locale = useLocale() as Locale;
  const makeCode = useMutation(api.notifications.lineGuest.makeCode);
  const [made, setMade] = useState<{ url: string; code: string; whileLinked: boolean; since: number | null } | null>(null);
  const [switched, setSwitched] = useState(false);
  const panel = useRef<HTMLDivElement>(null);
  // The button they pressed is gone: a keyboard or screen reader goes on from what took its place.
  useEffect(() => { if (made) panel.current?.focus(); }, [made]);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<"failed" | "limit" | null>(null);
  // Their code arrived in our chat: the code has done its work.
  if (made && linked && (!made.whileLinked || linkedAt !== made.since)) {
    setMade(null);
    setSwitched(made.whileLinked);
  }

  async function press() {
    if (busy) return;
    setBusy(true);
    setFailed(null);
    try {
      const next = await makeCode({ page, locale });
      setSwitched(false);
      setMade({ ...next, whileLinked: linked, since: linkedAt });
    } catch (err) {
      const code = err instanceof ConvexError ? (err.data as { code?: string }).code : undefined;
      setFailed(code === "line_codes_day" ? "limit" : "failed");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section data-testid="line-updates" data-linked={linked} aria-labelledby="line-updates-title" className={cn("rounded-2xl border border-border bg-card p-5 text-center", className)}>
      <h2 id="line-updates-title" className="font-serif text-xl font-semibold text-foreground">{t("title")}</h2>
      <p role="status" className="mt-2 text-sm leading-relaxed text-muted-foreground">{t(switched ? "switched" : linked ? "linked" : "intro")}</p>
      {made ? (
        <div ref={panel} tabIndex={-1} role="group" aria-labelledby="line-updates-title" aria-describedby="line-updates-code" className="mt-4 grid justify-items-center gap-3 outline-none">
          {/* A computer can't open LINE's links, so it shows the phone what to open; a phone just opens it. */}
          <div className="hidden justify-items-center gap-3 pointer-fine:grid">
            {/* Should it not load, the code below still works. */}
            <InlineErrorBoundary message="" renderFallback={() => null}>
              <Suspense fallback={<div aria-hidden className="size-44 rounded-lg bg-white p-2" />}>
                <QrCode value={made.url} label={t("qrLabel")} className="size-44 rounded-lg bg-white p-2" />
              </Suspense>
              <p className="text-sm text-foreground">{t("scan")}</p>
            </InlineErrorBoundary>
          </div>
          <div className="grid w-full gap-3 pointer-fine:hidden">
            <Button asChild className="min-h-11 w-full">
              <a href={made.url} target="_blank" rel="noreferrer"><MessageCircle aria-hidden className="size-4" />{t("open")}</a>
            </Button>
            <p className="text-sm text-foreground">{t("send")}</p>
          </div>
          <p id="line-updates-code" className="text-xs leading-relaxed text-muted-foreground">
            {t("typed")} <span className="whitespace-nowrap"><span translate="no" className="font-semibold tracking-wide text-foreground">{made.code}</span>.</span> {t("once")}
          </p>
        </div>
      ) : (
        <Button type="button" variant={linked ? "outline" : "default"} className="mt-4 min-h-11 w-full aria-disabled:opacity-60" aria-disabled={busy || undefined} onClick={() => void press()}>
          {busy ? <Spinner aria-hidden className="size-4 text-current" /> : <MessageCircle aria-hidden className="size-4" />}
          {t(linked ? "another" : "button")}
        </Button>
      )}
      {failed ? <p role="alert" className="mt-3 text-sm text-destructive">{t(failed)}</p> : null}
    </section>
  );
}
