import { CalendarPlus, Copy, Mail, MapPin, Share2 } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useLocale, useTranslations } from "use-intl";
import { type PublicBooking } from "@/lib/booking/backend-types";
import { useResortContact } from "@/components/global/ResortContact";
import { useCopyAddress } from "@/components/global/use-copy-address";
import { downloadStayCalendar } from "@/lib/stay-actions";
import { cn } from "@/lib/utils";
import { formatDate, formatMoney } from "@/shared/format";
import { isoMonthShort } from "@/shared/format/dates";

const reducedMotion = () => typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/** Plays one Web Animation unless the guest asked for less motion; the element's own styles are the end state. */
function playOnce(element: HTMLElement | null, keyframes: Keyframe[], options: KeyframeAnimationOptions) {
  if (!element || reducedMotion() || typeof element.animate !== "function") return;
  const animation = element.animate(keyframes, options);
  // Cancelling rejects `finished`; browsers mark that as handled, test DOMs may not.
  animation.finished.catch(() => {});
  return () => animation.cancel();
}

const label = "text-[10px] font-semibold uppercase tracking-[0.12em] opacity-70";
const placeholder = "block h-4 rounded bg-muted";

/**
 * The booking success page's stay pass. While the page checks the payment it is an outline with the
 * check count and no stay details; once the page has confirmed the payment it fills in with the stay
 * and the reference staff look it up by. It slides in when `slideIn` is set and shines once when confirmed.
 */
export function StayPass({ booking, checks, slideIn, onSlideIn }: {
  /** Only a booking the page has confirmed; without it the pass is the checking outline. */
  booking?: PublicBooking;
  checks: { done: number; total: number };
  /** Slide in on mount: the page sets it for the first pass only, so Check again does not replay it. */
  slideIn: boolean;
  onSlideIn: () => void;
}) {
  const t = useTranslations("Stay");
  const bookingT = useTranslations("Booking");
  const locale = useLocale();
  const pass = useRef<HTMLDivElement>(null);
  const shine = useRef<HTMLDivElement>(null);
  const confirmed = Boolean(booking);
  // The staff lookup code; a stay without one shows, shares and files no reference, as on My trip.
  const reference = booking?.confirmationCode || undefined;

  // Before paint, so the finished pass never flashes for a frame before it slides in.
  useLayoutEffect(() => {
    if (!slideIn) return;
    onSlideIn();
    return playOnce(pass.current, [{ opacity: 0, transform: "translateY(12px)" }, { opacity: 1, transform: "none" }],
      { duration: 450, easing: "cubic-bezier(0.2, 0.8, 0.2, 1)" });
  // Mount only: the first render's `slideIn` decides, and the page's callback is new on every render.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => confirmed ? playOnce(shine.current, [{ transform: "translateX(-100%)" }, { transform: "translateX(100%)" }],
    { duration: 1100, delay: 300, easing: "ease-out" }) : undefined, [confirmed]);

  const count = t("passCheckCount", { count: checks.done, total: checks.total });

  const end = (side: "checkIn" | "checkOut") => {
    const date = booking?.[side];
    return (
      <div className={side === "checkOut" ? "text-right" : undefined}>
        <p className={label}>{t(side === "checkIn" ? "checkInLabel" : "checkOutLabel")}</p>
        {booking && date ? (
          <>
            <p className="font-serif text-4xl font-semibold leading-none">{Number(date.slice(8))}</p>
            <p className="mt-1 text-xs opacity-80">{isoMonthShort(date, locale, { year: true })}</p>
            <p className="text-xs font-semibold">
              {t(side === "checkIn" ? "fromTime" : "byTime", { time: side === "checkIn" ? booking.checkInLocal : booking.checkOutLocal })}
            </p>
          </>
        ) : <span className={cn(placeholder, "mt-1 h-9 w-12", side === "checkOut" && "ml-auto")} />}
      </div>
    );
  };

  return (
    <div className="mt-6">
      <div
        ref={pass}
        data-testid="stay-pass"
        data-state={confirmed ? "confirmed" : "checking"}
        className={cn(
          "relative overflow-hidden rounded-2xl border-[1.5px] text-left transition-[background-color,border-color,color] duration-700 motion-reduce:transition-none",
          confirmed ? "border-primary bg-primary text-primary-foreground" : "border-dashed border-border bg-card text-foreground",
        )}
      >
        <div ref={shine} aria-hidden style={{ transform: "translateX(-100%)" }} className="pointer-events-none absolute inset-0 bg-[linear-gradient(115deg,transparent_35%,rgba(255,255,255,0.18)_50%,transparent_65%)]" />
        <div className="px-5 pb-3.5 pt-4">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <p className={label}>{t("passLabel")}</p>
              {booking ? <p className="font-semibold [overflow-wrap:anywhere]">{booking.propertyName}</p> : <span className={cn(placeholder, "mt-1 w-36 max-w-full")} />}
            </div>
            <div className="shrink-0 text-right">
              <p className={label}>{bookingT("guests")}</p>
              {booking ? <p className="font-semibold tabular-nums">{booking.guests}</p> : <span className={cn(placeholder, "ml-auto mt-1 w-6")} />}
            </div>
          </div>
          <div className="mt-4 flex items-center justify-between">
            {end("checkIn")}
            <div className="mx-2.5 flex min-w-8 flex-1 flex-col items-center gap-1">
              {booking ? <span className="text-center text-[11px] font-semibold leading-tight">{t("stayNights", { nights: booking.nights })}</span> : null}
              <span aria-hidden className="w-full border-t-[1.5px] border-dashed border-current/40" />
            </div>
            {end("checkOut")}
          </div>
        </div>
        <div aria-hidden className="mx-3.5 border-t-2 border-dashed border-current opacity-20" />
        {booking ? (
          <div className="px-5 pb-4 pt-3">
            {reference ? (
              <>
                <p className={label}>{t("passReference")}</p>
                <p data-testid="stay-pass-reference" className="font-mono text-2xl font-semibold tracking-wider [overflow-wrap:anywhere]">{reference}</p>
              </>
            ) : null}
            {booking.amountPaid > 0 ? (
              <p className="mt-1 text-xs opacity-80">{t("paid")} {formatMoney(booking.amountPaid, booking.currency, { locale })}</p>
            ) : null}
            <p className="mt-1 text-xs opacity-70">{t("resortTime")}</p>
          </div>
        ) : (
          <div className="px-5 pb-4 pt-3">
            <p className="mb-2 flex justify-between gap-2 text-xs font-semibold">
              <span className="min-w-0">{t("passChecks")}</span>
              <span data-testid="stay-pass-checks" className="shrink-0 whitespace-nowrap font-medium tabular-nums text-muted-foreground">{count}</span>
            </p>
            <div role="progressbar" aria-label={t("passChecks")} aria-valuemin={0} aria-valuemax={checks.total} aria-valuenow={checks.done} aria-valuetext={count} className="h-1.5 overflow-hidden rounded-full bg-muted">
              <div className="h-full rounded-full bg-gold transition-[width] duration-300 motion-reduce:transition-none" style={{ width: `${(checks.done / checks.total) * 100}%` }} />
            </div>
          </div>
        )}
      </div>
      {booking ? <StayPassActions booking={booking} reference={reference} /> : null}
    </div>
  );
}

const action = "group flex min-w-0 flex-col items-center gap-1.5 rounded-xl px-0.5 py-1 text-xs font-semibold leading-tight text-foreground [overflow-wrap:break-word] hyphens-auto focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background";

function ActionTile({ icon }: { icon: ReactNode }) {
  return <span className="grid size-11 place-items-center rounded-xl border border-border bg-card shadow-sm transition-colors group-hover:bg-muted [&_svg]:size-5">{icon}</span>;
}

/** Calendar, Directions, Share and Contact for a confirmed stay. */
function StayPassActions({ booking, reference }: { booking: PublicBooking; reference?: string }) {
  const t = useTranslations("Stay");
  const navT = useTranslations("Nav");
  const locale = useLocale();
  const [notice, setNotice] = useState("");
  const contact = useResortContact();
  const copy = useCopyAddress(contact.address);
  const villa = booking.propertyName ?? "";

  // Shares the stay as text, never this page's link: it holds the booking's access token.
  async function share() {
    setNotice("");
    const text = t("passShareText", {
      villa,
      checkIn: formatDate(booking.checkIn, { locale, style: "long" }),
      checkOut: formatDate(booking.checkOut, { locale, style: "long" }),
      reference: reference ?? "none",
    });
    if (typeof navigator.share === "function") {
      try {
        await navigator.share({ title: t("calendarSummary", { villa }), text });
        return;
      } catch (err) {
        // Closing the share sheet is not a failure, and nothing is copied.
        if ((err as { name?: unknown } | null)?.name === "AbortError") return;
      }
    }
    try {
      await navigator.clipboard.writeText(text);
      setNotice(t("passCopied"));
    } catch {
      // Nothing could be copied: show the text so the guest can copy it themselves.
      setNotice(text);
    }
  }

  return (
    <>
      {/* Four across only from 460 px: narrower, long ru/de/th labels would break mid-word. */}
      <div className="mt-4 grid grid-cols-2 gap-x-1 gap-y-3 min-[460px]:grid-cols-4">
        <button type="button" onClick={() => downloadStayCalendar({ ...booking, reference }, t, contact.address)} className={action}>
          <ActionTile icon={<CalendarPlus aria-hidden />} />{t("addToCalendar")}
        </button>
        {contact.mapsUrl ? (
          <a href={contact.mapsUrl} target="_blank" rel="noopener noreferrer" className={action}>
            <ActionTile icon={<MapPin aria-hidden />} />{t("directions")}
          </a>
        ) : (
          <button type="button" onClick={copy.copy} className={action}>
            <ActionTile icon={<Copy aria-hidden />} /><span aria-live="polite">{copy.label}</span>
          </button>
        )}
        <button type="button" onClick={() => void share()} className={action}>
          <ActionTile icon={<Share2 aria-hidden />} />{t("passShare")}
        </button>
        <a href={`mailto:${contact.email}`} className={action}>
          <ActionTile icon={<Mail aria-hidden />} />{navT("contact")}
        </a>
      </div>
      {contact.mapsUrl ? null : <p className="mt-2 text-center text-xs text-muted-foreground">{contact.address}</p>}
      <p role="status" aria-live="polite" data-testid="stay-pass-notice" className="mt-2 text-xs text-muted-foreground">{notice}</p>
    </>
  );
}
