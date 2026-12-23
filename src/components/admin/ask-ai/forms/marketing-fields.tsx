import { useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import { useEffect, type ReactNode } from "react";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { useCardFormat } from "@/lib/ask-ai/card-format";
import { cn } from "@/lib/utils";
import type { TaskFormProps } from "./task-forms";

/*
 * What the Ask AI task forms share: pill choices, a labelled field, reporting the request, and pickers on the Marketing screens' own lists. The server checks every value again
 * when it prepares the card.
 */

/** The select's value for "none" in an optional picker (Radix Select has no empty value); the form keeps "". */
const NONE = "__none";

/** A row of pill-shaped radios that wraps on a phone; arrow keys move between them, as native radios do. */
export function PillChoice<T extends string>({ name, legend, value, options, onChange }: {
  name: string;
  legend: string;
  value: T | null;
  options: readonly { value: T; label: string; disabled?: boolean }[];
  onChange: (value: T) => void;
}) {
  return (
    <fieldset className="grid min-w-0 gap-2">
      <legend className="mb-2 text-sm font-medium leading-none">{legend}</legend>
      <div className="flex flex-wrap gap-2">
        {options.map((option) => (
          <label
            key={option.value}
            className={cn(
              "inline-flex min-h-11 items-center rounded-full border border-border bg-background px-4 text-sm font-medium transition-colors duration-150 ease-out",
              "has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring has-[:checked]:border-primary has-[:checked]:bg-primary has-[:checked]:text-primary-foreground",
              option.disabled ? "cursor-not-allowed opacity-50" : "cursor-pointer hover:bg-muted",
            )}
          >
            <input
              type="radio"
              name={name}
              value={option.value}
              checked={value === option.value}
              disabled={option.disabled}
              onChange={() => onChange(option.value)}
              className="sr-only"
            />
            {option.label}
          </label>
        ))}
      </div>
    </fieldset>
  );
}

/** A label, its control, and an optional hint under it. */
export function Field({ id, label, hint, children }: { id: string; label: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <div className="grid min-w-0 gap-1.5">
      <Label htmlFor={id}>{label}</Label>
      {children}
      {hint ? <p id={`${id}-hint`} className="text-xs text-muted-foreground">{hint}</p> : null}
    </div>
  );
}

/** "Campaign (optional)": a field label with the optional mark, in the viewer's language. */
export function useOptional() {
  const { t } = useCardFormat();
  return (label: string) => t("forms.marketing.optional", { label });
}

type Option = { value: string; label: string };

/** A picker on a loaded list; `none` adds a "none" first option (optional fields). */
export function PickerSelect({ id, value, onChange, options, placeholder, none, describedBy }: {
  id: string;
  value: string;
  onChange: (value: string) => void;
  options: readonly Option[] | undefined;
  placeholder: string;
  none?: string;
  describedBy?: string;
}) {
  const { t } = useCardFormat();
  if (options === undefined) {
    return <p role="status" className="flex h-11 items-center gap-2 text-sm text-muted-foreground"><Spinner aria-hidden className="size-4" />{t("forms.marketing.loading")}</p>;
  }
  return (
    <Select value={value || (none ? NONE : undefined)} onValueChange={(next) => { if (next) onChange(next === NONE ? "" : next); }}>
      <SelectTrigger id={id} className="h-11 w-full" aria-describedby={describedBy}>
        <SelectValue placeholder={placeholder} />
      </SelectTrigger>
      <SelectContent>
        {none ? <SelectItem value={NONE}>{none}</SelectItem> : null}
        {options.map((option) => <SelectItem key={option.value} value={option.value}>{option.label}</SelectItem>)}
      </SelectContent>
    </Select>
  );
}

/** Campaigns to pick from, newest first as the Marketing pickers list them; archived ones are left out. */
function useCampaignOptions(): Option[] | undefined {
  const campaigns = useQuery(api.marketing.queries.listCampaignOptions, {});
  return campaigns?.filter((campaign) => campaign.status !== "archived").map((campaign) => ({ value: campaign._id, label: campaign.name }));
}

/** The campaign picker every marketing form uses; `optional` adds "No campaign". */
export function CampaignField({ id, value, onChange, optional = false }: { id: string; value: string; onChange: (id: string) => void; optional?: boolean }) {
  const { t } = useCardFormat();
  const withOptional = useOptional();
  const options = useCampaignOptions();
  const empty = options !== undefined && options.length === 0;
  return (
    <Field id={id} label={optional ? withOptional(t("rows.campaign")) : t("rows.campaign")} hint={empty && !optional ? t("forms.marketing.noCampaigns") : undefined}>
      <PickerSelect
        id={id}
        value={value}
        onChange={onChange}
        options={options}
        placeholder={t("forms.marketing.chooseCampaign")}
        none={optional ? t("forms.marketing.noCampaign") : undefined}
        describedBy={empty && !optional ? `${id}-hint` : undefined}
      />
    </Field>
  );
}

/** The card's own request when the form opens to edit one, as a plain record (`{}` for a new one). */
export function initialArgs(initial: unknown): Record<string, unknown> {
  return initial !== null && typeof initial === "object" ? (initial as Record<string, unknown>) : {};
}

export const stringArg = (args: Record<string, unknown>, key: string) => (typeof args[key] === "string" ? args[key] : "");

/** Reports the form's request, null while it is incomplete; only when it changes, so a fresh copy of the same lookup reports nothing new. */
export function useReportRequest(request: Record<string, unknown> | null, onChange: TaskFormProps["onChange"]) {
  const text = request === null ? null : JSON.stringify(request);
  useEffect(() => {
    onChange(text === null ? null : (JSON.parse(text) as unknown));
  }, [text, onChange]);
}
