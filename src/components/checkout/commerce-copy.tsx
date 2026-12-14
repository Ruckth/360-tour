import { useTranslations } from "use-intl";
import { useMemo } from "react";
import { formatMoney } from "@/shared/format";
import type { CommerceCopy } from "./types";
import type { HoldButtonCopy } from "@/components/ui/hold-button";
import { formatResort } from "@/shared/format/dates";

/** The Commerce translator with the till's money and Bangkok dates (refusalText, guestFactText and the receipt use it). */
export function useCommerceCopy(): CommerceCopy {
  const t = useTranslations("Commerce");
  return useMemo(() => ({
    t: (key, values) => t(key, values),
    has: (key) => t.has(key),
    money: (satang) => formatMoney(satang),
    date: (at) => formatResort(at, "d MMM yyyy"),
  }), [t]);
}

/** The hold-to-confirm lines for a void or a refund (Commerce.hold), and its translator for the labels. */
export function useHoldCopy(kind: "void" | "refund") {
  const t = useTranslations("Commerce.hold");
  const copy: HoldButtonCopy = {
    hint: t("hint"),
    holding: t("holding"),
    seconds: (seconds) => t("seconds", { seconds }),
    busy: t(kind === "void" ? "voiding" : "refunding"),
    done: t(kind === "void" ? "voidedHint" : "refundedHint"),
    fallback: t("withoutHolding"),
  };
  return { t, copy };
}
