import { useId } from "react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useCommerceCopy } from "./commerce-copy";

/** How the guest agreed, written down with the change. */
export function ConsentField({ label, value, onChange, disabled }: { label?: string; value: string; onChange: (text: string) => void; disabled: boolean }) {
  const { t } = useCommerceCopy();
  const id = useId();
  return (
    <div className="grid gap-1.5">
      <Label htmlFor={id}>{label ?? t("edits.agreement")}</Label>
      <Input id={id} className="h-11" autoComplete="off" maxLength={300} disabled={disabled} value={value} onChange={(event) => onChange(event.target.value)} />
    </div>
  );
}
