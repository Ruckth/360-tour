import { MAX_SPEND_NOTE } from "convex/shared/marketingReport";
import { spendChipRange, SPEND_CHIP_IDS, type SpendChip } from "convex/shared/spendRanges";
import { resortTodayIso } from "convex/shared/time";
import { useEffect, useId, useMemo, useState } from "react";
import { ExpandableContent } from "@/components/ui/expandable";
import { Input } from "@/components/ui/input";
import { formatCardValue, useCardFormat } from "@/lib/ask-ai/card-format";
import { CampaignField, Field, PillChoice, initialArgs, requestText, stringArg, useOptional } from "./marketing-fields";
import type { TaskFormProps } from "./task-forms";

type Range = SpendChip | "custom";
const RANGES: readonly Range[] = [...SPEND_CHIP_IDS, "custom"];

/** A typed baht amount with at most two decimals ("4,250.50"), or null. */
function bahtOf(text: string): number | null {
  const cleaned = text.replace(/[,\s฿]/g, "");
  if (!/^\d+(\.\d{1,2})?$/.test(cleaned)) return null;
  const value = Number(cleaned);
  return value > 0 ? value : null;
}

/**
 * Record ad spend: the campaign, what it cost, and the days it covers: the spend dialog's date chips (yesterday,
 * last 7 days, last week, this month; the same shared rule) or two dates. The chosen days show under the chips.
 */
export function RecordAdSpendForm({ initial, onChange }: TaskFormProps) {
  const format = useCardFormat();
  const { t } = format;
  const withOptional = useOptional();
  const start = useMemo(() => initialArgs(initial), [initial]);
  const [campaignId, setCampaignId] = useState(stringArg(start, "campaign_id"));
  const [amount, setAmount] = useState(typeof start.amount_baht === "number" ? String(start.amount_baht) : "");
  const [range, setRange] = useState<Range>(RANGES.find((value) => value === start.range) ?? "last7");
  const [from, setFrom] = useState(stringArg(start, "from"));
  const [to, setTo] = useState(stringArg(start, "to"));
  const [note, setNote] = useState(stringArg(start, "note"));
  const ids = { campaign: useId(), amount: useId(), from: useId(), to: useId(), note: useId(), range: useId() };
  const today = resortTodayIso();

  const baht = bahtOf(amount);
  const days = range === "custom" ? (from && to ? { from, to } : null) : spendChipRange(range, today);
  const datesOk = days !== null && days.from <= days.to;
  const request = requestText(campaignId && baht !== null && datesOk
    ? {
      campaign_id: campaignId, amount_baht: baht, range,
      ...(range === "custom" ? { from, to } : {}), ...(note.trim() ? { note: note.trim() } : {}),
    }
    : null);
  useEffect(() => {
    onChange(request === null ? null : (JSON.parse(request) as unknown));
  }, [request, onChange]);

  const covers = days && datesOk
    ? `${formatCardValue({ type: "date", date: days.from }, format)} – ${formatCardValue({ type: "date", date: days.to }, format)}`
    : null;

  return (
    <div className="grid gap-4">
      <CampaignField id={ids.campaign} value={campaignId} onChange={setCampaignId} />

      <Field id={ids.amount} label={t("forms.adSpend.amount")}>
        <div className="relative">
          <span aria-hidden className="pointer-events-none absolute start-3 top-1/2 -translate-y-1/2 text-sm text-muted-foreground">฿</span>
          <Input id={ids.amount} value={amount} onChange={(event) => setAmount(event.target.value)} inputMode="decimal" autoComplete="off" placeholder="4,250" className="h-11 ps-7" />
        </div>
      </Field>

      <div className="grid gap-1.5">
        <PillChoice
          name={ids.range}
          legend={t("forms.adSpend.dates")}
          value={range}
          onChange={setRange}
          options={RANGES.map((value) => ({ value, label: t(`forms.adSpend.ranges.${value}`) }))}
        />
        {covers ? <p role="status" className="text-xs text-muted-foreground">{covers}</p> : null}
      </div>

      <ExpandableContent open={range === "custom"}>
        <div className="grid grid-cols-2 gap-3">
          <Field id={ids.from} label={t("rows.spendFrom")}>
            <Input id={ids.from} type="date" max={today} value={from} onChange={(event) => setFrom(event.target.value)} className="h-11" />
          </Field>
          <Field id={ids.to} label={t("rows.spendTo")}>
            <Input id={ids.to} type="date" min={from || undefined} value={to} onChange={(event) => setTo(event.target.value)} className="h-11" />
          </Field>
        </div>
      </ExpandableContent>

      <Field id={ids.note} label={withOptional(t("rows.spendNote"))}>
        <Input id={ids.note} value={note} onChange={(event) => setNote(event.target.value)} maxLength={MAX_SPEND_NOTE} autoComplete="off" placeholder={t("forms.adSpend.notePlaceholder")} className="h-11" />
      </Field>
    </div>
  );
}
