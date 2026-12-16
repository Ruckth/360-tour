import { api } from "convex/_generated/api";
import { useQuery } from "convex/react";
import { normalizeCouponCode } from "convex/shared/offers";
import { Gift } from "lucide-react";
import { useEffect, useState } from "react";
import { useLocale, useTranslations } from "use-intl";
import { Button } from "@/components/ui/button";
import { localizeHref } from "@/i18n/routing";
import { useInviteText, type FriendOffer } from "@/lib/invite/invite-text";
import { clearInvite, inviteDaysLeft, inviteEndsAt, saveInvite, useStoredInviteRaw } from "@/lib/invite/landing";
import { cn } from "@/lib/utils";
import Link from "@/platform/link";
import { useSearchParams } from "@/platform/navigation";

/**
 * The friend's side of an invite. `hero` sits on the home photo (the `/i/<code>`
 * redirect lands on `/?invite=CODE`) and keeps the invite in this browser; `slim` repeats it on the
 * villa and booking pages. The inviter's first name and the offer come live from `invites.resolve`,
 * so a paused code or invites turned off take the banner away. An ended invite says so once.
 */
export function InviteBanner({ variant, className }: { variant: "hero" | "slim"; className?: string }) {
  return variant === "hero" ? <HeroInvite className={className} /> : <Invite variant="slim" linked="" className={className} />;
}

/** Only the home hero reads `?invite=` (the redirect's landing). */
function HeroInvite({ className }: { className?: string }) {
  const param = useSearchParams().get("invite");
  return <Invite variant="hero" linked={param ? normalizeCouponCode(param) : ""} className={className} />;
}

function Invite({ variant, linked, className }: { variant: "hero" | "slim"; linked: string; className?: string }) {
  const stored = useStoredInviteRaw();
  const [now] = useState(() => Date.now());
  const [ended, setEnded] = useState<string | null>(null);
  const expired = stored && !linked && now >= inviteEndsAt(stored) ? stored : null;

  useEffect(() => {
    if (!expired) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- browser storage is read after hydration; the ended note shows once
    setEnded(expired.firstName);
    clearInvite();
  }, [expired]);

  const code = linked || (stored && !expired ? stored.code : "");
  if (code) return <LiveInvite code={code} fromLink={Boolean(linked)} variant={variant} className={className} />;
  if (ended) return <EndedNote name={ended} variant={variant} className={className} />;
  return null;
}

function EndedNote({ name, variant, className }: { name: string; variant: "hero" | "slim"; className?: string }) {
  const t = useTranslations("Invite");
  return (
    <p role="status" className={cn(variant === "hero" ? "absolute inset-x-4 bottom-4 z-10 mx-auto max-w-xl rounded-xl bg-black/45 px-3 py-2 text-sm text-white backdrop-blur-md" : "text-sm text-muted-foreground", className)}>
      {t("expired", { name })}
    </p>
  );
}

function LiveInvite({ code, fromLink, variant, className }: { code: string; fromLink: boolean; variant: "hero" | "slim"; className?: string }) {
  const t = useTranslations("Invite");
  const text = useInviteText();
  const locale = useLocale();
  const stored = useStoredInviteRaw();
  const resolved = useQuery(api.marketing.invites.resolve, { code });

  useEffect(() => {
    if (resolved === undefined) return;
    if (resolved === null) {
      // Unknown, paused or invites off: nothing to keep.
      if (stored?.code === code) clearInvite();
      return;
    }
    // The newest link wins; reopening the same link doesn't restart the booking window.
    if (fromLink && stored?.code !== code) {
      saveInvite({ code, firstName: resolved.firstName, openedAt: Date.now(), bookWithinDays: resolved.bookWithinDays });
    }
  }, [code, fromLink, resolved, stored?.code]);

  if (!resolved) return null;
  const offer = resolved.offers[0] as FriendOffer | undefined;
  const daysLeft = stored?.code === code ? inviteDaysLeft(stored) : resolved.bookWithinDays;
  const rule = [offer ? text.offerCondition(offer) : "", t("bookWithin", { days: daysLeft })].filter(Boolean).join(" · ");
  const title = offer ? t("bannerTitle", { name: resolved.firstName, offer: text.offerShort(offer) }) : t("bannerTitleNoOffer", { name: resolved.firstName });

  if (variant === "slim") {
    return (
      <div data-testid="invite-banner-slim" className={cn("grid grid-cols-[auto_minmax(0,1fr)] items-center gap-2 rounded-lg border border-gold/30 bg-gold/10 px-3 py-2 text-sm", className)}>
        <Gift className="size-4 text-gold-text" aria-hidden="true" />
        <p className="[overflow-wrap:anywhere]"><b className="font-semibold">{title}</b><span className="text-muted-foreground"> · {rule}</span></p>
      </div>
    );
  }
  return (
    <div
      data-testid="invite-banner"
      className={cn("absolute inset-x-4 bottom-4 z-10 mx-auto grid max-w-xl grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-3 rounded-2xl border border-white/30 bg-white/20 p-3 text-[#fffaf0] shadow-lg backdrop-blur-md", className)}
    >
      <span className="grid size-10 place-items-center rounded-full bg-gold text-navy"><Gift className="size-5" aria-hidden="true" /></span>
      <span className="grid min-w-0 gap-0.5">
        <b className="text-[15px] leading-snug [overflow-wrap:anywhere]">{title}</b>
        <span className="text-xs opacity-90 [overflow-wrap:anywhere]">{rule}</span>
      </span>
      <Button asChild size="sm" className="bg-[#fffaf0] text-navy hover:bg-white">
        <Link href={localizeHref("/#villas", locale)}>{t("seeVillas")}</Link>
      </Button>
    </div>
  );
}
