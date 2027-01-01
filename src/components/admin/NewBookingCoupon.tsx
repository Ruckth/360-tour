import { api } from "convex/_generated/api";
import { normalizeCouponCode, type OfferResult } from "convex/shared/offers";
import { useConvex } from "convex/react";
import { useEffect, useState } from "react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Spinner } from "@/components/ui/spinner";
import { couponCoversWholeStay, couponUnavailableError } from "@/lib/booking/coupon";
import { couponRefusalDetails, useCouponRefusalReporter } from "@/lib/booking/coupon-refusals";
import { cn } from "@/lib/utils";
import { formatMoney } from "@/shared/format";
import { errorText } from "@/shared/format/errors";
import { useDebounced } from "./admin-bulk";
import type { AdminProperty } from "./admin-bookings-shared";
import { couponProblemMessage } from "./marketing/marketing-format";
import { QuoteVerdictBox } from "./marketing/TestQuotePanel";

/** `custom`: a custom price replaces the villa rate, so no code is used. */
type For = { property: AdminProperty | undefined; dates: { checkIn: string; checkOut: string }; custom: boolean };

/** The coupon of a new booking, priced live with the guest quote (marketing.previewCoupon) for the villa and dates. */
export function useBookingCoupon({ property, dates: { checkIn, checkOut }, custom }: For) {
  const reportRefusal = useCouponRefusalReporter("admin_booking");
  const [input, setInput] = useState("");
  /** createBooking refused the code (e.g. its last use went meanwhile). */
  const [error, setError] = useState("");
  const typed = normalizeCouponCode(input), settled = normalizeCouponCode(useDebounced(input, 300)), live = Boolean(typed) && !custom;
  const quote = useCouponQuote(live && settled === typed && property && checkIn && checkOut > checkIn ? { code: typed, propertySlug: property.slug, checkIn, checkOut } : null);
  const result = live && quote.status === "ready" ? quote.result : null, invalid = result?.couponStatus === "invalid";
  // Only a code the quote applies is sent; when the quote couldn't run (e.g. an archived villa), the server decides.
  const toSend = live && (quote.status === "error" || result?.couponStatus === "applied") ? typed : undefined;

  const refusal = result ? result.problem?.code ?? (result.couponStatus === "coupon_worse" ? "coupon_worse" : undefined) : undefined;
  useEffect(() => { reportRefusal(typed, refusal); }, [typed, refusal, reportRefusal]);

  return {
    input, typed, live, quote, invalid, error, toSend,
    waiting: live && Boolean(property && checkIn && checkOut) && (settled !== typed || quote.status === "checking"),
    problem: invalid ? "Clear the coupon code or use one that applies to this stay." : "",
    /** What the guest pays with it; null until it is known. */
    total: result?.total ?? null,
    type: (text: string) => { setInput(text); setError(""); },
    clearError: () => setError(""),
    /** Whether the booking was refused because of the code: then it says so, and asks for the quote again. */
    refused(failure: unknown) {
      const refused = toSend ? couponUnavailableError(failure) : null;
      if (!toSend || !refused) return false;
      reportRefusal(toSend, couponRefusalDetails(failure)?.problem);
      setError(
        couponCoversWholeStay(refused)
          ? `${toSend} covers the whole stay, so it can’t be used on a booking. Clear it, or set a custom price.`
          : errorText(failure, "This code can’t be used now. Clear it to book at the villa rate."),
      );
      quote.refresh();
      return true;
    },
  };
}

/** The code, and under it what it does to this stay. `ranged`: the villa's last price is set later. */
export function BookingCouponField({ coupon: { input, typed, live, quote, waiting, invalid, error, type }, property, dates, custom, ranged, disabled }: For & {
  coupon: ReturnType<typeof useBookingCoupon>; ranged: boolean; disabled: boolean;
}) {
  return (
    <div className="grid content-start gap-1.5">
      <Label htmlFor="nb-coupon">
        Coupon code <span className="font-normal text-muted-foreground">(optional)</span>
      </Label>
      <Input
        id="nb-coupon"
        value={input}
        onChange={(event) => type(event.target.value)}
        placeholder="e.g. SUMMER15"
        autoComplete="off"
        autoCapitalize="characters"
        spellCheck={false}
        maxLength={40}
        disabled={disabled || custom}
        aria-invalid={invalid || error ? true : undefined}
        aria-describedby="nb-coupon-status"
        className="h-11 font-mono font-semibold tracking-wide placeholder:font-sans placeholder:font-normal placeholder:tracking-normal"
      />
      <div id="nb-coupon-status" aria-live="polite" className="grid content-start gap-1.5">
        {custom && typed ? (
          <p className="text-xs text-muted-foreground">A custom price replaces the villa rate, so the code isn’t used.</p>
        ) : !live ? null : !property || !dates.checkIn || !dates.checkOut ? (
          <p className="text-xs text-muted-foreground">Choose the villa and dates to check the code.</p>
        ) : waiting ? (
          <p className="flex items-center gap-2 text-xs text-muted-foreground">
            <Spinner label="Checking the code" className="size-3.5" />
            Checking {typed}…
          </p>
        ) : quote.status === "error" ? (
          <p className="text-xs text-muted-foreground">{quote.message} The code is checked again when you create the booking.</p>
        ) : ranged && quote.status === "ready" ? (
          <p className={cn("text-xs", invalid ? "text-destructive" : "text-muted-foreground")}>
            {quote.result.problem ? `${couponProblemMessage(quote.result.problem)}.` : quote.result.couponStatus === "applied" ? `${typed} comes off when you set the final price, if it can still be used.` : "The direct price is better. The code isn’t sent."}
          </p>
        ) : quote.status === "ready" ? (
          <QuoteVerdictBox result={quote.result}>
            <p className="mt-1 text-xs text-muted-foreground">
              Total {formatMoney(quote.result.total, property.currency)}
              {quote.result.couponStatus === "applied" ? ` with ${typed}` : quote.result.couponStatus === "coupon_worse" ? " at the direct rate. The code isn’t sent." : ""}
            </p>
          </QuoteVerdictBox>
        ) : null}
      </div>
    </div>
  );
}

type CouponQuote =
  | { status: "idle" | "checking" }
  | { status: "error"; message: string }
  | { status: "ready"; result: OfferResult };

/**
 * One-off guest quote for the code on this stay. Answers for older inputs are dropped, and
 * `refresh` asks again (after createBooking refused the code).
 */
function useCouponQuote(args: { code: string; propertySlug: string; checkIn: string; checkOut: string } | null) {
  const convex = useConvex();
  const [nonce, setNonce] = useState(0);
  const key = args ? `${JSON.stringify(args)}#${nonce}` : "";
  const [answer, setAnswer] = useState<{ key: string; quote: CouponQuote } | null>(null);
  useEffect(() => {
    if (!args) return;
    let active = true;
    convex
      .query(api.marketing.public.previewCoupon, args)
      .then((result) => {
        if (active) setAnswer({ key, quote: { status: "ready", result } });
      })
      .catch((err: unknown) => {
        if (active) setAnswer({ key, quote: { status: "error", message: errorText(err, "Couldn’t check the code.") } });
      });
    return () => {
      active = false;
    };
    // `key` covers the args and the refresh nonce.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, convex]);
  const quote: CouponQuote = !args ? { status: "idle" } : answer?.key === key ? answer.quote : { status: "checking" };
  return { ...quote, refresh: () => setNonce((current) => current + 1) } as CouponQuote & { refresh: () => void };
}
