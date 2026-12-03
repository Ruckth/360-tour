"use client";

import { useTranslations } from "@/platform/intl";
import { useId, useState } from "react";
import { parseMoneyInput } from "@/lib/money-input";
import type { RangedPrice } from "convex/shared/rangedPrice";
import { Label } from "@/components/ui/label";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { NativeSelect } from "@/components/ui/native-select";

type Props = {
  value: RangedPrice | undefined;
  onChange: (value: RangedPrice | undefined) => void;
  fixedAmount: number;
  currency: string;
  showCancellationPolicy?: boolean;
  showPackageReferenceHint?: boolean;
};

export function RangePriceFields({ value, onChange, fixedAmount, currency, showCancellationPolicy = true, showPackageReferenceHint = false }: Props) {
  const id = useId();
  const t = useTranslations("Commerce.range");
  return <fieldset className="grid min-w-0 gap-3">
    <div className="grid gap-1"><Label htmlFor={id}>{t("mode")}</Label>
      <NativeSelect id={id} value={value ? "range" : "fixed"} onChange={event => {
        if (event.target.value === "fixed") onChange(undefined);
        else onChange({ minimum: Number.isFinite(fixedAmount) ? fixedAmount : 0, maximum: 0, deposit: 0, conditions: "" });
      }}><option value="fixed">{t("fixed")}</option><option value="range">{t("range")}</option></NativeSelect>
    </div>
    {value && <>
      {showPackageReferenceHint && <p className="text-sm text-muted-foreground">{t("packageReference")}</p>}
      <div className="grid gap-2 sm:grid-cols-3">{(["minimum", "maximum", "deposit"] as const).map(key => <div className="grid gap-1" key={key}>
        <Label htmlFor={id + key}>{t(key === "deposit" ? "depositUnit" : key, { currency })}</Label>
        <RangeAmountInput id={id + key} value={value[key]} onChange={amount => onChange({ ...value, [key]: amount })} />
      </div>)}</div>
      <Label htmlFor={id + "conditions"}>{t("conditions")}</Label>
      <Textarea id={id + "conditions"} required maxLength={1000} value={value.conditions} onChange={e => onChange({ ...value, conditions: e.target.value })} />
      {showCancellationPolicy && <><Label htmlFor={id + "policy"}>{t("cancellationOptional")}</Label>
      <Textarea id={id + "policy"} maxLength={1000} value={value.cancellationPolicy ?? ""} onChange={e => onChange({ ...value, cancellationPolicy: e.target.value || undefined })} /></>}
    </>}
  </fieldset>;
}

function RangeAmountInput({ id, value, onChange }: { id: string; value: number; onChange: (value: number) => void }) {
  const formatted = Number.isFinite(value) && value > 0 ? String(value / 100) : "";
  const [input, setInput] = useState({ value, text: formatted });
  const text = Object.is(value, input.value) ? input.text : formatted;
  return <Input id={id} inputMode="decimal" required value={text} onChange={event => {
    const next = event.target.value;
    const amount = parseMoneyInput(next);
    setInput({ value: amount, text: next });
    onChange(amount);
  }} />;
}

