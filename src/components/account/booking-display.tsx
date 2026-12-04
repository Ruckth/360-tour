import { accountBookingHref } from "@/lib/account/account-links";
import { formatBusinessDate, formatResortInstant } from "@/lib/account/account-format";
import { useLocale, useTranslations } from "@/platform/intl";
import { ItemRow, StatusLabel } from "./AccountParts";
import type { BookingRow } from "./account-types";

/** "12 Dec – 15 Dec 2026" for a stay; "Tue 12 Dec 2026, 14:00" for a service (resort time). */
export function bookingWhen(row: Pick<BookingRow, "kind" | "from" | "to" | "startAt">, locale: string) {
  if (row.kind === "stay" && row.to) return `${formatBusinessDate(row.from, locale, { year: false })} – ${formatBusinessDate(row.to, locale)}`;
  if (row.startAt !== null) return formatResortInstant(row.startAt, locale, { time: true });
  return formatBusinessDate(row.from, locale, { weekday: true });
}

function CalendarChip({ iso, locale }: { iso: string; locale: string }) {
  const [y, m, d] = iso.split("-").map(Number);
  const month = new Intl.DateTimeFormat(locale, { month: "short", timeZone: "UTC" }).format(Date.UTC(y ?? 2000, (m ?? 1) - 1, d ?? 1));
  return (
    <span aria-hidden="true" className="grid size-12 shrink-0 place-content-center rounded-md bg-muted text-center leading-none">
      <b className="text-lg text-foreground">{d}</b>
      <span className="mt-0.5 text-[10px] font-bold uppercase tracking-wider text-gold-text">{month}</span>
    </span>
  );
}

export function BookingRowItem({ row, from, testId }: { row: BookingRow; from?: string; testId?: string }) {
  const t = useTranslations("Account");
  const locale = useLocale();
  const party = row.guests ? t("guestsCount", { count: row.guests }) : null;
  return (
    <ItemRow
      testId={testId}
      href={accountBookingHref(row.key, locale, from)}
      media={<CalendarChip iso={row.from} locale={locale} />}
      title={row.title}
      detail={
        <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <StatusLabel status={row.status} />
          <span>{bookingWhen(row, locale)}</span>
          {party ? <span>· {party}</span> : null}
          {row.reference ? <span>· {t("referenceShort", { reference: row.reference })}</span> : null}
        </span>
      }
    />
  );
}
