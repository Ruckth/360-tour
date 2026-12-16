import { useEffect, useState } from "react";
import type { useConvex } from "convex/react";
import { useTranslations } from "use-intl";
import { normalizeCouponCode } from "convex/shared/offers";
import { type CouponNotice, type CouponSource } from "@/components/booking/CouponField";
import { useCouponCopy } from "@/components/booking/coupon-copy";
import { useCouponPreview } from "@/components/booking/useCouponPreview";
import {
  couponCoversWholeStay,
  couponFromParam,
  couponPhase,
  stayPrice,
  summaryNote,
  type couponUnavailableError,
} from "@/lib/booking/coupon";
import { arrivalCoupon } from "@/lib/marketing/capture";
import { clearInvite, readInvite, useStoredInviteRaw } from "@/lib/invite/landing";

export function useBookingCouponState({
  initialCoupon,
  liveClient,
  property,
  checkIn,
  checkOut,
  nights,
  isRange,
  quote,
  setError,
  setPriceRaise,
}: {
  initialCoupon: string;
  liveClient: ReturnType<typeof useConvex>;
  property: { slug: string; source: "live"; currency: string };
  checkIn: string;
  checkOut: string;
  nights: number;
  isRange: boolean;
  quote: { subtotal: number; discountAmount: number };
  setError: (value: string) => void;
  setPriceRaise: (value: { code: string; detail: string } | null) => void;
}) {
  const couponT = useTranslations("Coupon");
  const inviteT = useTranslations("Invite");
  const invite = useStoredInviteRaw();
  // The attached coupon code (null = none), where it came from, and the entry under "Have a code?".
  const [couponCode, setCouponCode] = useState<string | null>(() => couponFromParam(initialCoupon) || null);
  const [couponSource, setCouponSource] = useState<CouponSource>(() => (couponFromParam(initialCoupon) ? "link" : "typed"));
  const [couponDraft, setCouponDraft] = useState(() => couponFromParam(initialCoupon));
  const [couponOpen, setCouponOpen] = useState(false);
  const [couponEntryError, setCouponEntryError] = useState<string | null>(null);
  const [couponNotice, setCouponNotice] = useState<CouponNotice | null>(null);

  // Release 3a: with no `?coupon=` here, the coupon of the link this tab arrived through still counts as a link coupon.
  // Else a friend's invite kept from `/?invite=` (until it ends or is refused).
  useEffect(() => {
    if (couponFromParam(initialCoupon)) return;
    const carried = couponFromParam(arrivalCoupon()) || readInvite()?.code || "";
    if (!carried) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- tab storage is client-only, so the carried coupon seeds editable state after hydration
    setCouponCode(carried);
    setCouponSource("link");
    setCouponDraft(carried);
  }, [initialCoupon]);

  const activeCouponCode = couponCode;
  const couponStay =
    property.source === "live" && nights > 0 && !isRange
      ? { propertySlug: property.slug, checkIn, checkOut }
      : null;
  const { preview: couponPreview, retry: retryCoupon, reportRefusal } = useCouponPreview(liveClient, activeCouponCode, couponStay);
  const phase = couponPhase(activeCouponCode, couponPreview);
  const price = stayPrice({
    subtotal: quote.subtotal,
    directDiscount: quote.discountAmount,
    code: activeCouponCode,
    offer: phase.kind === "applied" ? phase.result : null,
  });
  const couponCopy = useCouponCopy(property.currency);
  const couponNoteMessage = summaryNote(activeCouponCode, phase, couponCopy.problemText);
  const viaInvite = invite !== null && activeCouponCode === invite.code;
  // Pre-filled from the friend's invite link (not typed): the invite then claims as a link, after a partner's.
  const couponVia = viaInvite && couponSource === "link" ? ("link" as const) : undefined;
  const couponNote = viaInvite && phase.kind === "applied"
    ? inviteT("couponNote", { name: invite.firstName })
    : couponNoteMessage ? couponCopy.text(couponNoteMessage) : null;
  // A refused invite (not a new guest, used, ended) is forgotten: its reason shows here this once.
  useEffect(() => {
    if (viaInvite && phase.kind === "rejected") clearInvite();
  }, [viaInvite, phase.kind]);
  const couponChecking = !isRange && phase.kind === "checking";

  function applyCoupon() {
    const code = normalizeCouponCode(couponDraft);
    setCouponDraft(code);
    setCouponNotice(null);
    setError("");
    if (!code) {
      setCouponEntryError(couponT("enterCode"));
      return;
    }
    setCouponEntryError(null);
    // A newly applied code re-prices the stay, which ends the price warning; a blank Apply does not.
    if (code !== couponCode) setPriceRaise(null);
    setCouponCode(code);
    setCouponSource("typed");
    setCouponOpen(false);
  }

  function changeCouponDraft(value: string) {
    setCouponDraft(value);
    setCouponEntryError(null);
    // Editing a refused code starts a new entry.
    if (phase.kind === "rejected") {
      setCouponCode(null);
      setCouponOpen(true);
    }
  }

  function removeCoupon() {
    if (!couponCode) return;
    setCouponNotice({ kind: "removed", code: couponCode, source: couponSource });
    setCouponCode(null);
    setCouponDraft("");
    setCouponOpen(false);
    setCouponEntryError(null);
  }

  function undoRemoveCoupon() {
    if (couponNotice?.kind !== "removed") return;
    setCouponCode(couponNotice.code);
    setCouponSource(couponNotice.source);
    setCouponDraft(couponNotice.code);
    setCouponNotice(null);
  }

  function handleCouponRefusal(couponSent: string, refused: NonNullable<ReturnType<typeof couponUnavailableError>>) {
    reportRefusal(couponSent, refused.problem?.code);
    if (couponSent === invite?.code) clearInvite();
    // Nothing was booked. Drop the code so the summary re-quotes at the direct price, and
    // let the guest see the new total before continuing.
    const detail = couponCoversWholeStay(refused)
      ? couponT("coversWholeStay")
      : refused.problem
        ? couponCopy.problemText(refused.problem)
        : refused.message ?? couponT("unavailableFallback");
    const shortDetail = detail.replace(/[.。]\s*$/, "");
    setCouponNotice({ kind: "ran_out", code: couponSent, detail: shortDetail });
    setPriceRaise({ code: couponSent, detail: shortDetail });
    setCouponCode(null);
    setCouponDraft("");
    setCouponOpen(false);
  }

  return {
    activeCouponCode,
    couponSource,
    couponVia,
    couponDraft,
    couponOpen,
    setCouponOpen,
    couponEntryError,
    couponNotice,
    phase,
    price,
    couponCopy,
    couponNote,
    couponChecking,
    applyCoupon,
    changeCouponDraft,
    removeCoupon,
    undoRemoveCoupon,
    retryCoupon,
    handleCouponRefusal,
  };
}
