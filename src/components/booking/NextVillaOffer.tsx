import { useState } from "react";
import { useConvex, useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import { useLocale, useTranslations } from "use-intl";
import Link from "@/platform/link";
import { defaultLocale, isLocale, localizeHref } from "@/i18n/routing";
import { rangeIntersectsDates } from "@/lib/booking/dates";
import { armNextVilla, readNextVilla } from "@/lib/booking/next-villa";
import { useStayBlockedDates } from "@/lib/booking/use-blocked-dates";

/** Under a confirmed stay, when the resort has another villa: book one for the same nights, or hear it is taken. */
export function NextVillaOffer({ bookingId }: { bookingId: string }) {
  const [next] = useState(readNextVilla);
  return next?.bookingId === bookingId ? <Offer property={next.property} checkIn={next.checkIn} checkOut={next.checkOut} /> : null;
}

function Offer({ property, checkIn, checkOut }: { property: string; checkIn: string; checkOut: string }) {
  const rawLocale = useLocale();
  const locale = isLocale(rawLocale) ? rawLocale : defaultLocale;
  const t = useTranslations("Booking");
  const others = useQuery(api.catalog.properties.list, {})?.filter((villa) => villa.slug !== property) ?? [];
  const blocked = useStayBlockedDates(useConvex(), others.map((villa) => villa._id), checkIn, checkOut);
  if (!others.length || !blocked) return null;
  if (others.every((villa) => rangeIntersectsDates(blocked[villa._id] ?? [], checkIn, checkOut))) {
    return <p className="text-sm text-muted-foreground">{t("anotherVillaTaken")}</p>;
  }
  return (
    <Link href={localizeHref(`/booking?${new URLSearchParams({ checkin: checkIn, checkout: checkOut })}`, locale)} onClick={armNextVilla}
      className="inline-flex min-h-11 items-center justify-center text-sm font-semibold underline underline-offset-4">
      {t("bookAnotherVilla")}
    </Link>
  );
}
