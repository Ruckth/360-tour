import { useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import type { CouponRow } from "convex/shared/marketingTypes";
import { resortTodayIso } from "convex/shared/time";
import { Search } from "lucide-react";
import { useEffect, useId, useMemo, useState } from "react";
import { StatusBadge } from "@/components/admin/StatusBadge";
import { couponQuick } from "@/components/admin/marketing/coupon-quick-actions";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Spinner } from "@/components/ui/spinner";
import { formatCardValue, useCardFormat } from "@/lib/ask-ai/card-format";
import { cn } from "@/lib/utils";
import { PillChoice, initialArgs, requestText, stringArg } from "./marketing-fields";
import type { TaskFormProps } from "./task-forms";

type Choice = "pause" | "resume" | "extend7" | "extend30" | "end_today";
/** Coupons listed under the search at once; typing narrows them. */
const SHOWN = 6;
const TONE = { active: "success", paused: "warning", draft: "neutral", archived: "muted" } as const;

function choiceOf(args: Record<string, unknown>): Choice | null {
  if (args.action === "extend") return args.extend_days === 30 ? "extend30" : "extend7";
  return args.action === "pause" || args.action === "resume" || args.action === "end_today" ? args.action : null;
}

const requestOf = (couponId: string, choice: Choice) =>
  choice === "extend7" || choice === "extend30"
    ? { coupon_id: couponId, action: "extend", extend_days: choice === "extend7" ? 7 : 30 }
    : { coupon_id: couponId, action: choice };

/**
 * Change a coupon: find it by code, then pause, resume, extend 7 or 30 days, or end it today. Only the changes the
 * Coupons list offers that coupon are shown (the list's own rule, couponQuick), and Extend is off once its stay dates
 * ended. Ask AI is for owners, who hold every Marketing right; the server checks the right again.
 */
export function ChangeCouponForm({ initial, onChange }: TaskFormProps) {
  const format = useCardFormat();
  const { t } = format;
  const start = useMemo(() => initialArgs(initial), [initial]);
  const [term, setTerm] = useState("");
  const [couponId, setCouponId] = useState(stringArg(start, "coupon_id"));
  const [choice, setChoice] = useState<Choice | null>(choiceOf(start));
  const searchId = useId();
  const coupons = useQuery(api.marketing.queries.listCoupons, {});
  const today = resortTodayIso();

  const open = useMemo(() => (coupons ?? []).filter((coupon) => coupon.status !== "archived"), [coupons]);
  const needle = term.trim().toUpperCase();
  const matches = open.filter((coupon) => !needle || coupon.code.includes(needle) || coupon.campaignName?.toUpperCase().includes(needle));
  const chosen = open.find((coupon) => coupon._id === couponId) ?? null;
  // The chosen coupon stays in view while the search moves on.
  const shown = [...(chosen && !matches.slice(0, SHOWN).includes(chosen) ? [chosen] : []), ...matches.slice(0, SHOWN)];

  const quick = chosen ? couponQuick(chosen, [], today, { draft: true, publish: true }) : null;
  const choices: { value: Choice; label: string; disabled?: boolean }[] = quick ? [
    ...(quick.pause ? [{ value: "pause" as const, label: t("forms.changeCoupon.pause") }] : []),
    ...(quick.resume ? [{ value: "resume" as const, label: t("forms.changeCoupon.resume") }] : []),
    ...(quick.extend ? [
      { value: "extend7" as const, label: t("forms.changeCoupon.extend", { days: 7 }), disabled: quick.stayEnded },
      { value: "extend30" as const, label: t("forms.changeCoupon.extend", { days: 30 }), disabled: quick.stayEnded },
    ] : []),
    ...(quick.endToday ? [{ value: "end_today" as const, label: t("forms.changeCoupon.endToday") }] : []),
  ] : [];
  const valid = chosen && choice && choices.some((option) => option.value === choice && !option.disabled);

  const request = requestText(valid ? requestOf(chosen._id, choice) : null);
  useEffect(() => {
    onChange(request === null ? null : (JSON.parse(request) as unknown));
  }, [request, onChange]);

  return (
    <div className="grid gap-4">
      <div className="grid gap-1.5">
        <Label htmlFor={searchId}>{t("forms.changeCoupon.search")}</Label>
        <div className="relative">
          <Search aria-hidden className="pointer-events-none absolute start-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            id={searchId}
            type="search"
            value={term}
            onChange={(event) => setTerm(event.target.value)}
            autoComplete="off"
            spellCheck={false}
            maxLength={40}
            placeholder={t("forms.changeCoupon.searchPlaceholder")}
            className="h-11 ps-9"
          />
        </div>
      </div>

      {coupons === undefined ? (
        <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground"><Spinner aria-hidden className="size-4" />{t("forms.marketing.loading")}</p>
      ) : shown.length === 0 ? (
        <p role="status" className="text-sm text-muted-foreground">{t("forms.changeCoupon.none")}</p>
      ) : (
        <fieldset className="grid min-w-0 gap-2">
          <legend className="sr-only">{t("rows.couponCode")}</legend>
          {shown.map((coupon) => (
            <CouponChoice key={coupon._id} coupon={coupon} group={searchId} checked={coupon._id === couponId} onPick={() => { setCouponId(coupon._id); setChoice(null); }} />
          ))}
        </fieldset>
      )}

      {chosen ? (
        choices.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t("forms.changeCoupon.noActions")}</p>
        ) : (
          <div className="grid gap-1.5">
            <PillChoice name={`${searchId}-action`} legend={t("forms.changeCoupon.action", { code: chosen.code })} value={choice} onChange={setChoice} options={choices} />
            {quick?.extend && quick.stayEnded ? <p className="text-xs text-muted-foreground">{t("forms.changeCoupon.stayEnded")}</p> : null}
          </div>
        )
      ) : null}
    </div>
  );
}

/** One coupon to pick: its code, status, discount and last booking day. */
function CouponChoice({ coupon, group, checked, onPick }: { coupon: CouponRow; group: string; checked: boolean; onPick: () => void }) {
  const format = useCardFormat();
  const { t } = format;
  const { benefit, bookTo } = coupon.rules;
  const discount = formatCardValue(benefit.kind === "percent" ? { type: "percent", basisPoints: benefit.percent } : { type: "money", satang: benefit.amount }, format);
  const ends = bookTo ? formatCardValue({ type: "date", date: bookTo }, format) : t("values.choice.noEnd");
  return (
    <label
      className={cn(
        "flex min-h-11 cursor-pointer items-center gap-3 rounded-lg border border-border bg-background px-3 py-2.5 transition-colors duration-150 ease-out hover:bg-muted/40 has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring",
        checked && "border-primary bg-primary/5",
      )}
    >
      <input type="radio" name={group} value={coupon._id} checked={checked} onChange={onPick} className="size-4 shrink-0 accent-primary" />
      <span className="grid min-w-0 flex-1 gap-0.5">
        <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <span className="font-mono text-sm font-semibold [overflow-wrap:anywhere]">{coupon.code}</span>
          <StatusBadge tone={TONE[coupon.status]} label={t(`values.choice.${coupon.status}`)} />
        </span>
        <span className="text-xs text-muted-foreground [overflow-wrap:anywhere]">
          {t("forms.changeCoupon.summary", { value: discount, date: ends })}
        </span>
      </span>
    </label>
  );
}
