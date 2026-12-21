import { percentMeansBaht } from "convex/shared/couponDiscount";
import { normalizeCouponCode } from "convex/shared/offers";
import { resortTodayIso } from "convex/shared/time";
import { useEffect, useId, useMemo, useState } from "react";
import { DISCOUNT_PRESETS } from "@/components/admin/marketing/coupon-form";
import { Input } from "@/components/ui/input";
import { formatCardValue, useCardFormat } from "@/lib/ask-ai/card-format";
import { cn } from "@/lib/utils";
import { CampaignField, Field, PillChoice, initialArgs, requestText, stringArg, useOptional } from "./marketing-fields";
import type { TaskFormProps } from "./task-forms";

type Unit = "percent" | "baht";
type AppliesTo = "stays" | "spa" | "both";
const APPLIES: readonly AppliesTo[] = ["stays", "spa", "both"];
/** The coupon builder's code rule, so the button stays off until the server would take the code. */
const CODE = /^[A-Z0-9-]{3,32}$/;

/** A typed amount as a number: "1,000", "฿500" and "15%" all read; anything else is null. */
function amountOf(text: string): number | null {
  const cleaned = text.replace(/[,\s฿%]/g, "");
  if (!/^\d+(\.\d{1,2})?$/.test(cleaned)) return null;
  const value = Number(cleaned);
  return value > 0 ? value : null;
}

/**
 * Create a coupon: the code, a % or ฿ discount (a preset or typed; over 100 with % reads as baht, as in the coupon
 * builder), what it applies to, an optional last booking day and campaign. The card shows the coupon before it is made.
 */
export function CreateCouponForm({ initial, onChange }: TaskFormProps) {
  const format = useCardFormat();
  const { t } = format;
  const withOptional = useOptional();
  const start = useMemo(() => initialArgs(initial), [initial]);
  const [code, setCode] = useState(stringArg(start, "code"));
  const [amount, setAmount] = useState(typeof start.discount === "number" ? String(start.discount) : "");
  const [unit, setUnit] = useState<Unit>(start.unit === "baht" ? "baht" : "percent");
  const [appliesTo, setAppliesTo] = useState<AppliesTo>(APPLIES.find((value) => value === start.applies_to) ?? "stays");
  const [lastDay, setLastDay] = useState(stringArg(start, "last_booking_day"));
  const [campaignId, setCampaignId] = useState(stringArg(start, "campaign_id"));
  const ids = { code: useId(), amount: useId(), lastDay: useId(), campaign: useId() };
  const today = resortTodayIso();

  const normalized = normalizeCouponCode(code);
  const discount = amountOf(amount);
  const readsAsBaht = unit === "percent" && discount !== null && percentMeansBaht(discount);
  const request = requestText(CODE.test(normalized) && discount !== null && (!lastDay || lastDay >= today)
    ? {
      code: normalized, discount, unit, applies_to: appliesTo,
      ...(lastDay ? { last_booking_day: lastDay } : {}), ...(campaignId ? { campaign_id: campaignId } : {}),
    }
    : null);
  useEffect(() => {
    onChange(request === null ? null : (JSON.parse(request) as unknown));
  }, [request, onChange]);

  return (
    <div className="grid gap-4">
      <Field id={ids.code} label={t("rows.couponCode")} hint={t("forms.createCoupon.codeHint")}>
        <Input
          id={ids.code}
          value={code}
          onChange={(event) => setCode(event.target.value.toUpperCase())}
          autoComplete="off"
          autoCapitalize="characters"
          spellCheck={false}
          maxLength={32}
          placeholder="SONGKRAN15"
          aria-describedby={`${ids.code}-hint`}
          className="h-11 font-mono uppercase tracking-wide"
        />
      </Field>

      <div className="grid gap-2">
        <Field id={ids.amount} label={t("rows.discount")} hint={readsAsBaht ? t("forms.createCoupon.readsAsBaht", { amount: formatCardValue({ type: "money", satang: Math.round(discount * 100) }, format) }) : undefined}>
          <div className="flex gap-2">
            <Input
              id={ids.amount}
              value={amount}
              onChange={(event) => {
                const typed = event.target.value;
                setAmount(typed);
                // A symbol typed with the number picks the unit, as in the coupon builder.
                if (typed.includes("%")) setUnit("percent");
                else if (typed.includes("฿")) setUnit("baht");
              }}
              inputMode="decimal"
              autoComplete="off"
              placeholder={unit === "percent" ? "15" : "500"}
              aria-describedby={readsAsBaht ? `${ids.amount}-hint` : undefined}
              className="h-11 min-w-0 flex-1"
            />
            <fieldset className="flex shrink-0 rounded-lg border border-border p-0.5">
              <legend className="sr-only">{t("forms.createCoupon.unit")}</legend>
              {(["percent", "baht"] as const).map((value) => (
                <label
                  key={value}
                  className={cn(
                    "grid min-h-10 min-w-11 cursor-pointer place-items-center rounded-md px-3 text-sm font-semibold text-muted-foreground transition-colors duration-150 ease-out hover:bg-muted",
                    "has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring has-[:checked]:bg-primary has-[:checked]:text-primary-foreground",
                  )}
                >
                  <input type="radio" name={`${ids.amount}-unit`} value={value} checked={unit === value} onChange={() => setUnit(value)} className="sr-only" />
                  {value === "percent" ? "%" : "฿"}
                </label>
              ))}
            </fieldset>
          </div>
        </Field>
        <div className="flex flex-wrap gap-1.5">
          {DISCOUNT_PRESETS.map((preset) => (
            <button
              key={preset.label}
              type="button"
              onClick={() => { setAmount(preset.value.replace(/,/g, "")); setUnit(preset.kind === "percent" ? "percent" : "baht"); }}
              className="min-h-10 rounded-full border border-border px-3 text-xs font-medium transition-colors duration-150 ease-out hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              {preset.label}
            </button>
          ))}
        </div>
      </div>

      <PillChoice
        name={`${ids.code}-applies`}
        legend={t("rows.appliesTo")}
        value={appliesTo}
        onChange={setAppliesTo}
        options={APPLIES.map((value) => ({ value, label: t(`values.choice.${value}`) }))}
      />

      <Field id={ids.lastDay} label={withOptional(t("rows.couponEnds"))} hint={t("forms.createCoupon.lastDayHint")}>
        <Input id={ids.lastDay} type="date" min={today} value={lastDay} onChange={(event) => setLastDay(event.target.value)} aria-describedby={`${ids.lastDay}-hint`} className="h-11" />
      </Field>

      <CampaignField id={ids.campaign} value={campaignId} onChange={setCampaignId} optional />
    </div>
  );
}
