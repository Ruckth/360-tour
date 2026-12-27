import { api } from "convex/_generated/api";
import { useMutation, useQuery } from "convex/react";
import { MessageCircle } from "lucide-react";
import { useState } from "react";
import { useLocale, useTranslations } from "use-intl";
import { InlineErrorBoundary } from "@/components/checkout/ErrorBoundary";
import { Button } from "@/components/ui/button";
import { QrCode } from "@/components/ui/qr-code";
import { Spinner } from "@/components/ui/spinner";
import type { Locale } from "@/i18n/routing";
import { cn } from "@/lib/utils";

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
  return <LineCard page={page} linked={offer.linked} className={className} />;
}

function LineCard({ page, linked, className }: { page: LinePage; linked: boolean; className?: string }) {
  const t = useTranslations("Stay.line");
  const locale = useLocale() as Locale;
  const makeCode = useMutation(api.notifications.lineGuest.makeCode);
  const [made, setMade] = useState<{ url: string; code: string; whileLinked: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  // Their code arrived in our chat: the code has done its work.
  if (made && linked && !made.whileLinked) setMade(null);

  async function press() {
    if (busy) return;
    setBusy(true);
    setFailed(false);
    try {
      setMade({ ...await makeCode({ page, locale }), whileLinked: linked });
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section data-testid="line-updates" data-linked={linked} aria-labelledby="line-updates-title" className={cn("rounded-2xl border border-border bg-card p-5 text-center", className)}>
      <h2 id="line-updates-title" className="font-serif text-xl font-semibold text-foreground">{t("title")}</h2>
      <p role="status" className="mt-2 text-sm leading-relaxed text-muted-foreground">{t(linked ? "linked" : "intro")}</p>
      {made ? (
        <div className="mt-4 grid justify-items-center gap-3">
          {/* A computer can't open LINE's links, so it shows the phone what to open; a phone just opens it. */}
          <div className="hidden justify-items-center gap-3 pointer-fine:grid">
            <QrCode value={made.url} label={t("qrLabel")} className="size-44 rounded-lg bg-white p-2" />
            <p className="text-sm text-foreground">{t("scan")}</p>
          </div>
          <div className="grid w-full gap-3 pointer-fine:hidden">
            <Button asChild className="min-h-11 w-full">
              <a href={made.url} target="_blank" rel="noreferrer"><MessageCircle aria-hidden className="size-4" />{t("open")}</a>
            </Button>
            <p className="text-sm text-foreground">{t("send")}</p>
          </div>
          <p className="text-xs leading-relaxed text-muted-foreground">
            {t("typed")} <span translate="no" className="font-mono font-semibold text-foreground">{made.code}</span>. {t("once")}
          </p>
        </div>
      ) : (
        <Button type="button" variant={linked ? "outline" : "default"} className="mt-4 min-h-11 w-full" disabled={busy} onClick={() => void press()}>
          {busy ? <Spinner aria-hidden className="size-4 text-current" /> : <MessageCircle aria-hidden className="size-4" />}
          {t(linked ? "another" : "button")}
        </Button>
      )}
      {failed ? <p role="alert" className="mt-3 text-sm text-destructive">{t("failed")}</p> : null}
    </section>
  );
}
