"use client";

import { CreditCard, Landmark, QrCode } from "lucide-react";
import { useTranslations } from "@/platform/intl";
import { cn } from "@/lib/utils";
import { TrustRow, type TrustRowMethod } from "./TrustRow";

export type PaySheetChoice = {
  method: TrustRowMethod;
  providerId: string | null;
  mode: "hosted" | "embedded" | "desk_display";
};

export function choiceKey(choice: PaySheetChoice): string {
  return `${choice.method}:${choice.mode}:${choice.providerId ?? "manual"}`;
}

/** Orders server-offered choices per guest language: Thai sees Thai QR first, others see card first. */
export function orderPayChoices(choices: readonly PaySheetChoice[], locale: string): PaySheetChoice[] {
  const order: readonly TrustRowMethod[] = locale === "th" ? ["promptpay", "transfer", "card"] : ["card", "promptpay", "transfer"];
  return [...choices].sort((a, b) => order.indexOf(a.method) - order.indexOf(b.method));
}

const ICONS = {
  promptpay: QrCode,
  card: CreditCard,
  transfer: Landmark,
} as const;

/**
 * Shared payment method chooser (W1b-3). Surface-independent: renders only the server-gated
 * choices in locale-aware order, with accessible radio semantics and the real-capability TrustRow.
 */
export function PaySheet({
  choices,
  selected,
  onSelect,
  locale,
  disabled = false,
  className,
}: {
  choices: readonly PaySheetChoice[];
  selected: PaySheetChoice | null;
  onSelect: (choice: PaySheetChoice) => void;
  locale: string;
  disabled?: boolean;
  className?: string;
}) {
  const t = useTranslations("GuestPay");
  const ordered = orderPayChoices(choices, locale);
  if (!ordered.length) return null;

  const selectedKey = selected ? choiceKey(selected) : null;
  const trustMethods: TrustRowMethod[] = [];
  for (const choice of ordered) {
    if (!trustMethods.includes(choice.method)) trustMethods.push(choice.method);
  }

  return (
    <div data-testid="pay-sheet" className={cn("space-y-4", className)}>
      <fieldset className="space-y-2.5" disabled={disabled}>
        <legend className="text-sm font-semibold text-foreground">{t("methodsLegend")}</legend>
        <div role="radiogroup" aria-label={t("methodsLegend")} className="grid gap-2.5">
          {ordered.map((choice, index) => {
            const key = choiceKey(choice);
            const checked = selectedKey === key;
            const Icon = ICONS[choice.method];
            const title = choice.method === "promptpay"
              ? t("promptpayTitle")
              : choice.method === "card"
                ? t("cardTitle")
                : t("transferTitle");
            const hint = choice.method === "promptpay"
              ? choice.mode === "embedded" ? t("promptpayEmbeddedHint") : t("promptpayHostedHint")
              : choice.method === "card"
                ? t("cardHint")
                : t("transferHint");
            const showRecommended = index === 0 && choice.method === "promptpay" && locale === "th";

            return (
              <button
                key={key}
                type="button"
                role="radio"
                aria-checked={checked}
                data-testid={`pay-choice-${choice.method}`}
                disabled={disabled}
                onClick={() => onSelect(choice)}
                className={cn(
                  "flex min-h-14 w-full items-start gap-3 rounded-xl border p-3.5 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                  checked
                    ? "border-primary bg-primary/5 ring-1 ring-primary dark:bg-primary/15"
                    : "border-border bg-card hover:border-foreground/30",
                  disabled && "cursor-not-allowed opacity-60",
                )}
              >
                <span
                  aria-hidden="true"
                  className={cn(
                    "mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-full border-2",
                    checked ? "border-primary" : "border-muted-foreground/50",
                  )}
                >
                  {checked ? <span className="size-2.5 rounded-full bg-primary" /> : null}
                </span>
                <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-muted text-foreground">
                  <Icon className="size-5" aria-hidden="true" />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="flex flex-wrap items-center gap-2 text-sm font-semibold text-foreground">
                    <span>{title}</span>
                    {showRecommended ? (
                      <span className="rounded-full bg-gold/15 px-2 py-0.5 text-[11px] font-semibold text-gold-text">
                        {t("recommended")}
                      </span>
                    ) : null}
                  </span>
                  <span className="mt-0.5 block text-xs leading-relaxed text-muted-foreground">{hint}</span>
                </span>
              </button>
            );
          })}
        </div>
      </fieldset>
      <TrustRow methods={trustMethods} />
    </div>
  );
}
