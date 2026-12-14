import type { Id } from "convex/_generated/dataModel";
import {
  stayAddOnQuestionCatalog,
  type IntakePreference,
} from "convex/shared/intakeCatalog";
import {
  DEFAULT_STAY_ADD_ON_CURRENCY,
  isPerGuestChargeUnit,
  STAY_ADD_ON_CHARGE_UNIT_LABELS,
  STAY_ADD_ON_CHARGE_UNIT_OPTIONS,
  STAY_ADD_ON_DESCRIPTION_MAX,
  STAY_ADD_ON_NAME_MAX,
  STAY_ADD_ON_NOTICE_HOURS,
  type StayAddOnLimitKind,
  type StayAddOnPropertyScope,
} from "convex/shared/stayAddOns";
import { Archive, Gift } from "lucide-react";
import { useMemo, type ReactNode } from "react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { SelectField } from "@/components/ui/select-field";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import { formatMoney } from "@/shared/format";
import { PillRadioGroup } from "./PillRadioGroup";
import {
  eligiblePropertiesForLimit,
  formatPropertyLabel,
  parsePriceToSatang,
  selectableProperties,
  type AddOnFormDraft,
  type CatalogueProperty,
  type CommitField,
  type FormFieldErrors,
  type VatProfile,
} from "./stayAddOnForm";

const VAT_OPTIONS: readonly { value: VatProfile; label: string }[] = [
  { value: "standard", label: "Standard VAT · 7% included" },
  { value: "exempt", label: "VAT exempt" },
];

const VILLA_SCOPE_OPTIONS: readonly { value: StayAddOnPropertyScope; label: string }[] = [
  { value: "all", label: "All villas" },
  { value: "selected", label: "Only some" },
];

export function AddOnThumb({
  imageUrl,
  name,
  archived = false,
  className,
}: {
  imageUrl?: string;
  name: string;
  archived?: boolean;
  className?: string;
}) {
  if (imageUrl) {
    return (
      // eslint-disable-next-line react-app/no-raw-img
      <img
        src={imageUrl}
        alt={name ? `Photo of ${name}` : "Stay add-on photo"}
        className={cn("size-10 shrink-0 rounded-lg border border-border bg-muted object-cover", className)}
      />
    );
  }
  return (
    <span
      aria-hidden
      className={cn(
        "inline-flex size-10 shrink-0 items-center justify-center rounded-lg border border-border bg-muted text-muted-foreground",
        className,
      )}
    >
      {archived ? <Archive className="size-4" /> : <Gift className="size-4" />}
    </span>
  );
}

export function StayAddOnFieldsForm({
  draft,
  properties,
  existingLimitPropertyIds,
  isNew,
  disabled,
  fieldPrefix,
  validationError,
  fieldErrors = {},
  onChange,
  onCommit,
  photoControl,
}: {
  draft: AddOnFormDraft;
  properties: readonly CatalogueProperty[];
  existingLimitPropertyIds?: ReadonlySet<string>;
  isNew: boolean;
  disabled: boolean;
  fieldPrefix: string;
  validationError: string;
  fieldErrors?: FormFieldErrors;
  onChange: (patch: Partial<AddOnFormDraft>) => void;
  onCommit?: (field: CommitField) => void;
  photoControl: ReactNode;
}) {
  const parsedPrice = parsePriceToSatang(draft.priceText);
  const previewPrice = parsedPrice.ok
    ? `${formatMoney(parsedPrice.value, DEFAULT_STAY_ADD_ON_CURRENCY)} ${STAY_ADD_ON_CHARGE_UNIT_LABELS[draft.chargeUnit]}`
    : `— ${STAY_ADD_ON_CHARGE_UNIT_LABELS[draft.chargeUnit]}`;

  const villaOptions = useMemo(
    () => selectableProperties(properties, draft.propertyIds),
    [draft.propertyIds, properties],
  );

  const eligiblePropertiesForMax = useMemo(
    () =>
      eligiblePropertiesForLimit(
        properties,
        draft.propertyScope,
        draft.propertyIds,
        existingLimitPropertyIds,
      ),
    [draft.propertyIds, draft.propertyScope, existingLimitPropertyIds, properties],
  );

  const nameErrorId = `${fieldPrefix}-name-error`;
  const descHintId = `${fieldPrefix}-desc-hint`;
  const descErrorId = `${fieldPrefix}-desc-error`;
  const priceErrorId = `${fieldPrefix}-price-error`;
  const maxStayErrorId = `${fieldPrefix}-max-stay-error`;
  const maxPropErrorId = `${fieldPrefix}-max-prop-error`;
  const villasErrorId = `${fieldPrefix}-villas-error`;

  function handleToggleProperty(propertyId: Id<"properties">, checked: boolean) {
    const nextIds = checked
      ? [...new Set([...draft.propertyIds, propertyId])]
      : draft.propertyIds.filter((id) => id !== propertyId);
    onChange({ propertyIds: nextIds });
  }

  return (
    <div className="grid min-w-0 gap-5">
      {validationError ? (
        <p
          role="alert"
          className="rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive"
        >
          {validationError}
        </p>
      ) : null}

      <div className="grid min-w-0 gap-4 sm:grid-cols-[minmax(0,1fr)_auto]">
        <div className="grid min-w-0 gap-1.5">
          <Label htmlFor={`${fieldPrefix}-name`}>Name</Label>
          <Input
            id={`${fieldPrefix}-name`}
            name="name"
            value={draft.name}
            maxLength={STAY_ADD_ON_NAME_MAX}
            disabled={disabled}
            required
            placeholder="e.g. Celebration set"
            autoComplete="off"
            aria-invalid={Boolean(fieldErrors.name) || undefined}
            aria-describedby={fieldErrors.name ? nameErrorId : undefined}
            onChange={(event) => onChange({ name: event.target.value })}
            onBlur={() => onCommit?.("name")}
            onKeyDown={(event) => {
              if (!isNew && event.key === "Enter") {
                event.preventDefault();
                onCommit?.("name");
              }
            }}
          />
          {fieldErrors.name ? (
            <p id={nameErrorId} role="alert" className="text-xs text-destructive">
              {fieldErrors.name}
            </p>
          ) : null}
        </div>
        <div className="grid min-w-0 justify-items-start gap-1.5">
          <span className="text-sm font-medium">Photo (optional)</span>
          {photoControl}
        </div>
      </div>

      <div className="grid min-w-0 gap-1.5">
        <Label htmlFor={`${fieldPrefix}-desc`}>What guests get</Label>
        <Textarea
          id={`${fieldPrefix}-desc`}
          name="description"
          rows={2}
          value={draft.description}
          maxLength={STAY_ADD_ON_DESCRIPTION_MAX}
          disabled={disabled}
          placeholder="Flowers, balloons and a small cake, set up in your villa by 14:00 on the day you choose."
          aria-invalid={Boolean(fieldErrors.description) || undefined}
          aria-describedby={fieldErrors.description ? `${descErrorId} ${descHintId}` : descHintId}
          onChange={(event) => onChange({ description: event.target.value })}
          onBlur={() => onCommit?.("description")}
        />
        {fieldErrors.description ? (
          <p id={descErrorId} role="alert" className="text-xs text-destructive">
            {fieldErrors.description}
          </p>
        ) : null}
        <p id={descHintId} className="text-xs text-muted-foreground">
          Name and description are typed in English, like service names.
        </p>
      </div>

      <div className="grid min-w-0 max-w-xs gap-1.5">
        <Label htmlFor={`${fieldPrefix}-price`}>Price</Label>
        <div className="relative flex items-center">
          <span
            aria-hidden
            className="pointer-events-none absolute left-3 text-sm font-medium text-muted-foreground"
          >
            ฿
          </span>
          <Input
            id={`${fieldPrefix}-price`}
            name="price"
            inputMode="decimal"
            value={draft.priceText}
            placeholder="0"
            disabled={disabled}
            autoComplete="off"
            aria-invalid={Boolean(fieldErrors.price) || undefined}
            aria-describedby={fieldErrors.price ? priceErrorId : undefined}
            className="pl-7 tabular-nums"
            onChange={(event) => onChange({ priceText: event.target.value })}
            onBlur={() => onCommit?.("price")}
            onKeyDown={(event) => {
              if (!isNew && event.key === "Enter") {
                event.preventDefault();
                onCommit?.("price");
              }
            }}
          />
        </div>
        {fieldErrors.price ? (
          <p id={priceErrorId} role="alert" className="text-xs text-destructive">
            {fieldErrors.price}
          </p>
        ) : null}
      </div>

      <PillRadioGroup
        legend="Charged"
        name={`${fieldPrefix}-charge-unit`}
        value={draft.chargeUnit}
        options={STAY_ADD_ON_CHARGE_UNIT_OPTIONS}
        disabled={disabled}
        onChange={(chargeUnit) => onChange({ chargeUnit })}
      >
        <p className="text-xs text-muted-foreground" aria-live="polite">
          Guests see: <strong className="font-semibold text-foreground tabular-nums">{previewPrice}</strong>
        </p>
        {isPerGuestChargeUnit(draft.chargeUnit) ? (
          <p className="text-xs text-muted-foreground">
            Per guest counts every guest, children included.
          </p>
        ) : null}
      </PillRadioGroup>

      <PillRadioGroup
        legend="VAT"
        name={`${fieldPrefix}-vat`}
        value={draft.vatProfile}
        options={VAT_OPTIONS}
        disabled={disabled}
        onChange={(vatProfile) => onChange({ vatProfile })}
      >
        <p className="text-xs text-muted-foreground">
          The same choice as products. The receipt prints the matching VAT line.
        </p>
      </PillRadioGroup>

      <div className="grid min-w-0 gap-4 sm:grid-cols-2">
        <div className="grid min-w-0 content-start gap-1.5">
          <Label htmlFor={`${fieldPrefix}-notice`}>Notice</Label>
          <SelectField
            id={`${fieldPrefix}-notice`}
            name="noticeHours"
            aria-label="Notice"
            value={String(draft.noticeHours)}
            disabled={disabled}
            onValueChange={(value) => onChange({ noticeHours: Number(value) })}
            options={STAY_ADD_ON_NOTICE_HOURS.map((hours) => ({
              value: String(hours),
              label: `${hours} hours`,
            }))}
          />
          <p className="text-xs text-muted-foreground">
            Counted back from 14:00 on the day. Later than that, guests ask in Chat and the desk adds it.
          </p>
        </div>

        <div className="grid min-w-0 content-start gap-1.5">
          <Label htmlFor={`${fieldPrefix}-max-scope`}>Maximum</Label>
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <div className="min-w-0 flex-1">
              <SelectField
                id={`${fieldPrefix}-max-scope`}
                name="limitKind"
                aria-label="Maximum"
                value={draft.limitKind}
                disabled={disabled}
                onValueChange={(value) => onChange({ limitKind: value as StayAddOnLimitKind })}
                options={[
                  { value: "none", label: "No limit" },
                  { value: "per_stay", label: "Per stay" },
                  { value: "per_property", label: "Per villa type" },
                ]}
              />
            </div>
            {draft.limitKind === "per_stay" ? (
              <Input
                id={`${fieldPrefix}-max-stay`}
                aria-label="Maximum per stay"
                inputMode="numeric"
                value={draft.maxPerStayText}
                disabled={disabled}
                aria-invalid={Boolean(fieldErrors.maxPerStay) || undefined}
                aria-describedby={fieldErrors.maxPerStay ? maxStayErrorId : undefined}
                className="h-11 w-20 shrink-0 tabular-nums md:h-9"
                onChange={(event) => onChange({ maxPerStayText: event.target.value })}
                onBlur={() => onCommit?.("maxPerStay")}
                onKeyDown={(event) => {
                  if (!isNew && event.key === "Enter") {
                    event.preventDefault();
                    onCommit?.("maxPerStay");
                  }
                }}
              />
            ) : null}
          </div>
          {fieldErrors.maxPerStay ? (
            <p id={maxStayErrorId} role="alert" className="text-xs text-destructive">
              {fieldErrors.maxPerStay}
            </p>
          ) : null}
          {draft.limitKind === "per_property" ? (
            eligiblePropertiesForMax.length === 0 ? (
              <p className="text-xs text-muted-foreground">Select at least one villa below to set limits.</p>
            ) : (
              <div className="mt-1 grid min-w-0 gap-2 rounded-lg border border-border bg-muted/30 p-2.5">
                {eligiblePropertiesForMax.map((property) => {
                  const label = formatPropertyLabel(property);
                  return (
                    <div key={property._id} className="flex min-w-0 items-center justify-between gap-2">
                      <label
                        htmlFor={`${fieldPrefix}-max-prop-${property._id}`}
                        className="min-w-0 flex-1 text-xs font-medium text-foreground"
                      >
                        {label}
                      </label>
                      <Input
                        id={`${fieldPrefix}-max-prop-${property._id}`}
                        inputMode="numeric"
                        aria-label={`Maximum for ${label}`}
                        value={draft.maxByPropertyText[property._id] ?? ""}
                        placeholder="No limit"
                        disabled={disabled}
                        aria-invalid={Boolean(fieldErrors.maxByProperty) || undefined}
                        aria-describedby={fieldErrors.maxByProperty ? maxPropErrorId : undefined}
                        className="min-h-11 h-11 w-24 shrink-0 tabular-nums md:min-h-8 md:h-8"
                        onChange={(event) =>
                          onChange({
                            maxByPropertyText: {
                              ...draft.maxByPropertyText,
                              [property._id]: event.target.value,
                            },
                          })
                        }
                        onBlur={() => onCommit?.("maxByProperty")}
                        onKeyDown={(event) => {
                          if (!isNew && event.key === "Enter") {
                            event.preventDefault();
                            onCommit?.("maxByProperty");
                          }
                        }}
                      />
                    </div>
                  );
                })}
                {fieldErrors.maxByProperty ? (
                  <p id={maxPropErrorId} role="alert" className="text-xs text-destructive">
                    {fieldErrors.maxByProperty}
                  </p>
                ) : null}
              </div>
            )
          ) : (
            <p className="text-xs text-muted-foreground">
              Use per villa type when capacity differs by villa (for example, extra beds).
            </p>
          )}
        </div>
      </div>

      <PillRadioGroup
        legend="Villas"
        name={`${fieldPrefix}-villas`}
        value={draft.propertyScope}
        options={VILLA_SCOPE_OPTIONS}
        disabled={disabled}
        onChange={(propertyScope) => onChange({ propertyScope })}
      >
        {draft.propertyScope === "selected" ? (
          villaOptions.length === 0 ? (
            <p className="text-xs text-muted-foreground">No active villas found.</p>
          ) : (
            <div
              className="grid min-w-0 gap-1.5 rounded-lg border border-border p-2.5 sm:grid-cols-2"
              aria-describedby={fieldErrors.propertyIds ? villasErrorId : undefined}
            >
              {villaOptions.map((property) => {
                const checked = draft.propertyIds.includes(property._id);
                const label = formatPropertyLabel(property);
                return (
                  <label
                    key={property._id}
                    className="flex min-h-11 cursor-pointer items-center gap-2 rounded-md px-2 py-1 text-sm hover:bg-muted md:min-h-9"
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      aria-invalid={Boolean(fieldErrors.propertyIds) || undefined}
                      aria-describedby={fieldErrors.propertyIds ? villasErrorId : undefined}
                      onChange={(event) => handleToggleProperty(property._id, event.target.checked)}
                      className="size-4 shrink-0 accent-foreground"
                    />
                    <span className="min-w-0 break-words">{label}</span>
                  </label>
                );
              })}
            </div>
          )
        ) : null}
        {fieldErrors.propertyIds ? (
          <p id={villasErrorId} role="alert" className="text-xs text-destructive">
            {fieldErrors.propertyIds}
          </p>
        ) : null}
      </PillRadioGroup>

      <div className="flex min-w-0 items-start justify-between gap-4 rounded-lg border border-border bg-muted/20 p-3">
        <label htmlFor={`${fieldPrefix}-confirm`} className="grid min-w-0 cursor-pointer gap-0.5">
          <span className="text-sm font-medium text-foreground">Needs staff to confirm</span>
          <span className="text-xs text-muted-foreground">
            Guests send a request. When you confirm, they get a pay link. No money moves before that.
          </span>
        </label>
        <Switch
          id={`${fieldPrefix}-confirm`}
          checked={draft.requiresConfirmation}
          disabled={disabled}
          onCheckedChange={(requiresConfirmation) => onChange({ requiresConfirmation })}
        />
      </div>

      <fieldset className="grid min-w-0 gap-2.5" disabled={disabled}>
        <legend className="text-sm font-medium text-foreground">Questions to the guest</legend>
        <p className="text-xs text-muted-foreground">
          Picked from the questions catalogue, which keeps answers private and deletes them on schedule. No custom questions.
        </p>
        <div className="divide-y divide-border rounded-lg border border-border">
          {stayAddOnQuestionCatalog.map((field) => {
            const pref: IntakePreference = draft.questionPreferences[field.key] ?? "off";
            const enabled = pref !== "off";
            return (
              <div
                key={field.key}
                className="flex min-w-0 flex-wrap items-center justify-between gap-3 px-3 py-2.5"
              >
                <label className="flex min-w-0 flex-1 cursor-pointer items-start gap-2.5">
                  <input
                    type="checkbox"
                    checked={enabled}
                    onChange={(event) =>
                      onChange({
                        questionPreferences: {
                          ...draft.questionPreferences,
                          [field.key]: event.target.checked ? "optional" : "off",
                        },
                      })
                    }
                    className="mt-0.5 size-4 shrink-0 accent-foreground"
                  />
                  <span className="grid min-w-0 gap-0.5">
                    <span className="text-sm font-medium text-foreground">{field.label}</span>
                    <span className="text-xs text-muted-foreground">
                      {field.choices ? field.choices.join(" · ") : field.purpose}
                    </span>
                  </span>
                </label>
                <div className="w-28 shrink-0">
                  <SelectField
                    aria-label={`${field.label} requirement`}
                    value={enabled ? pref : "optional"}
                    disabled={disabled || !enabled}
                    onValueChange={(value) =>
                      onChange({
                        questionPreferences: {
                          ...draft.questionPreferences,
                          [field.key]: value as IntakePreference,
                        },
                      })
                    }
                    options={[
                      { value: "optional", label: "Optional" },
                      { value: "required", label: "Required" },
                    ]}
                    className="min-h-11 h-11 text-xs md:min-h-8 md:h-8"
                  />
                </div>
              </div>
            );
          })}
        </div>
      </fieldset>
    </div>
  );
}
