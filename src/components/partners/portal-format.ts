import type { PortalService, PortalStage } from "convex/shared/partnerPortal";
import type { Category, Rate } from "convex/shared/referralProgram";
import { useLocale, useTranslations } from "use-intl";
import { formatDate } from "@/shared/format/dates";
import { formatMoney, formatNumber } from "@/shared/format/money";

/**
 * How the portal words the server's already-masked data in the partner's language.
 * Formatting only: what a partner may see was decided on the server.
 */

const CATEGORY_ORDER: readonly Category[] = ["spa", "stays", "dining"];

/** Amounts are integer satang. */
export const baht = (satang: number) => formatMoney(satang, "THB");

/** A site path as the full link a guest opens. */
export const absoluteUrl = (path: string) =>
  typeof window === "undefined" ? path : new URL(path, window.location.origin).href;

/** "สปา 10% · ที่พัก 5%": the categories that earn, in the order partners know them. */
export function useRatesLine() {
  const t = useTranslations("Partners");
  const locale = useLocale();
  return (rates: Record<Category, Rate>) =>
    CATEGORY_ORDER.filter((category) => rates[category].kind !== "off").map((category) => {
      const rate = rates[category];
      const value = rate.kind === "percent"
        ? `${formatNumber(rate.bps / 100, { locale, maximumFractionDigits: 2 })}%`
        : rate.kind === "fixed" ? t("settings.rateFixed", { amount: baht(rate.amount) }) : "";
      return `${t(`links.destinations.${category}`)} ${value}`;
    }).join(" · ");
}

/** "Pool Villa · 2 nights", "นวดไทย · 90 นาที +1 รายการ". */
export function useServiceText() {
  const t = useTranslations("Partners.customers");
  return (service: PortalService) => {
    if (service.kind === "stay") return `${service.name} · ${t("nights", { count: service.nights })}`;
    if (service.kind === "service") {
      return [service.name, service.minutes ? t("minutes", { count: service.minutes }) : null, service.more ? t("more", { count: service.more }) : null]
        .filter(Boolean).join(" · ");
    }
    return t("otherService");
  };
}

/** A resort date ("2026-12-22") or an instant, short, in the portal's language. */
export function useShortDate() {
  const locale = useLocale();
  return (value: string | number) => formatDate(value, { locale, style: "short" });
}

/** The words for a referral's stage, and the badge tone. */
export function useStageLabel() {
  const t = useTranslations("Partners.customers.stages");
  const date = useShortDate();
  return (stage: PortalStage, service: PortalService, holdUntil: string | null) => {
    switch (stage) {
      case "booked": return { tone: "info" as const, label: service.kind === "stay" ? t("bookedStay") : t("bookedService") };
      case "checking": return { tone: "warning" as const, label: t("checking") };
      case "on_hold": return { tone: "neutral" as const, label: holdUntil ? t("holdUntil", { date: date(holdUntil) }) : t("onHold") };
      case "payable": return { tone: "success" as const, label: t("payable") };
      case "paid": return { tone: "success" as const, label: t("paid") };
      case "reversed": return { tone: "danger" as const, label: t("reversed") };
      default: return { tone: "muted" as const, label: t("none") };
    }
  };
}
