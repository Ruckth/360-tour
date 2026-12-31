import Link from '@/platform/link';
import { usePathname } from '@/platform/navigation';
import { useLocale, useTranslations } from 'use-intl';
import { useEffect, useSyncExternalStore } from 'react';
import { Button } from '@/components/ui/button';
import { localizeHref, stripLocalePrefix } from '@/i18n/routing';
import { focusGuestAfterConsent } from '@/lib/guest-bottom-inset';
import { analyticsRoute } from '@/lib/marketing/analytics';
import { isUntrackedPath, onConsentChange, readConsent, setConsent } from '@/lib/marketing/capture';
import { cn } from '@/lib/utils';

/**
 * Tells PostHog which page is showing, on every route (staff ones are never measured), and asks for the
 * measurement choice on guest pages. Capture and withdrawal are handled in lib/marketing.
 */
export function AnalyticsConsent() {
  const pathname = usePathname();
  const key = process.env.NEXT_PUBLIC_POSTHOG_KEY;
  const host = process.env.NEXT_PUBLIC_POSTHOG_HOST || 'https://us.i.posthog.com';
  useEffect(() => analyticsRoute(pathname, key ? { key, host } : null), [pathname, key, host]);
  // Never on staff screens or the counter display (those aren't visitors), nor on secret-link pages, which measure nothing.
  if (isUntrackedPath(pathname)) return null;
  const page = stripLocalePrefix(pathname).replace(/\/$/, "");
  // These pages place the same choice in the flow, beside the relevant guest controls.
  if (page === "" || page === "/booking" || page === "/chat" || page === "/privacy") return null;
  return <AnalyticsConsentChoice />;
}

export function AnalyticsConsentChoice({
  inline = false,
  className,
  onDecision = focusGuestAfterConsent,
}: {
  inline?: boolean;
  className?: string;
  onDecision?: () => void;
}) {
  const t = useTranslations('Consent');
  const locale = useLocale();
  // undefined until the browser has been read, so nobody who already answered sees the banner flash.
  const choice = useSyncExternalStore(onConsentChange, readConsent, () => undefined);
  if (choice !== null) return null;
  function choose(next: 'yes' | 'no') {
    onDecision();
    setConsent(next);
  }
  return <div
    className={cn(
      "rounded-xl border border-border bg-card px-3 py-2 text-xs text-card-foreground sm:p-4 sm:text-sm",
      !inline && "fixed inset-x-4 z-50 mx-auto max-h-[calc(100dvh-var(--guest-bottom-clearance,1rem)-2rem)] max-w-lg overflow-y-auto shadow-xl",
      className,
    )}
    style={inline ? undefined : { bottom: 'max(calc(1rem + env(safe-area-inset-bottom, 0px)), var(--guest-bottom-clearance, 0px))' }}
    role={inline ? "region" : "dialog"}
    aria-label={t('label')}
  >
    <p className="leading-snug sm:leading-relaxed">{t('message')}</p>
    {/* The two answers share a row and look the same, and neither outranks the page's own button. */}
    <div className="mt-1 flex flex-wrap items-center justify-end gap-x-2 sm:mt-3">
      <Link className="me-auto inline-flex min-h-11 min-w-20 flex-1 items-center text-muted-foreground underline underline-offset-2 hover:text-foreground" href={localizeHref('/privacy', locale)}><span className="min-w-0 hyphens-auto break-words">{t('details')}</span></Link>
      <span className="flex flex-wrap justify-end gap-1.5 sm:gap-2">
        <Button size="sm" variant="outline" className="min-h-11 px-2 sm:min-h-9 sm:px-3" onClick={() => choose('no')}>{t('decline')}</Button>
        <Button size="sm" variant="outline" className="min-h-11 px-2 sm:min-h-9 sm:px-3" onClick={() => choose('yes')}>{t('accept')}</Button>
      </span>
    </div>
  </div>;
}
