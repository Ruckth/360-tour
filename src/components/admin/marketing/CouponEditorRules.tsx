import type { ReactNode } from "react";
import type { Id } from "convex/_generated/dataModel";
import { COUPON_ITEM_KINDS, type CouponItemKind } from "convex/shared/guestCouponScope";
import { Wand2 } from "lucide-react";
import { Disclosure } from "@/components/ui/disclosure";
import { Button } from "@/components/ui/button";
import { DatePicker } from "@/components/ui/date-picker";
import { FieldLabel as Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { Textarea } from "@/components/ui/textarea";
import { FieldError, FieldHint, NumberField } from "./MarketingBits";
import type { CouponForm, CouponFormErrors, couponRulesFrom } from "./coupon-form";
import { formatMoney } from "@/shared/format";
import { generatedTerms } from "./marketing-format";
import type { CampaignOption, CouponDetail, MarketingProperty } from "./types";

const NO_CAMPAIGN = "none";

const ITEM_CHOICES: Record<CouponItemKind, { label: string; hint: string }> = {
  service: { label: "Services", hint: "Massages and treatments" },
  addon: { label: "Stay add-ons", hint: "Extras booked with a stay" },
  product: { label: "Products", hint: "Shop items" },
};

/** Fields folded into "More rules"; an error in one opens it. */
export const MORE_RULE_KEYS: readonly (keyof CouponFormErrors)[] = ["maxSaving", "bookTo", "stayTo", "minNights", "minSubtotal", "usageLimit", "budget"];

/** True when a saved coupon uses any rule kept under "More rules", so its page opens them. */
export function usesMoreRules(form: CouponForm) {
  return Boolean(
    form.campaignId || form.maxSaving || form.bookFrom || form.bookTo || form.stayFrom || form.stayTo || form.minNights || form.minSubtotal || form.usageLimit || form.budget || form.terms,
  );
}

/** A sub-heading inside the coupon card or More rules: no box of its own. */
function Group({ title, children, id, aside }: { title: string; children: ReactNode; id?: string; aside?: ReactNode }) {
  return (
    <section aria-labelledby={id} className="grid min-w-0 gap-3">
      <div className="flex items-center gap-3">
        <h4 id={id} className="flex-1 text-sm font-semibold text-foreground">
          {title}
        </h4>
        {aside}
      </div>
      {children}
    </section>
  );
}

type FieldSetter = <K extends keyof CouponForm>(key: K, value: CouponForm[K]) => void;

export function CouponScopeFields({
  id,
  form,
  properties,
  expanded,
  showItems,
  showBranches,
  branchChoices,
  savedLimits,
  onRemoveLimits,
  set,
  shown,
  err,
}: {
  id: string;
  form: CouponForm;
  properties: MarketingProperty[];
  expanded: boolean;
  showItems: boolean;
  showBranches: boolean;
  branchChoices: { _id: Id<"branches">; name: string }[];
  savedLimits: boolean;
  onRemoveLimits: () => void;
  set: FieldSetter;
  shown: (key: keyof CouponFormErrors) => string | undefined;
  err: (key: keyof CouponFormErrors) => ReactNode;
}) {
  return (
    <>
      <fieldset className="grid min-w-0 gap-2">
        <legend className="mb-2 text-xs font-normal text-muted-foreground">Applies to</legend>
        <ToggleGroup variant="segmented" tone="subtle" value={form.scope} onValueChange={(value: CouponForm["scope"]) => set("scope", value)} aria-label="Applies to" className="w-full flex-wrap">
          <ToggleGroupItem value="accommodation" className="whitespace-nowrap px-3">Stays</ToggleGroupItem>
          <ToggleGroupItem value="services" className="whitespace-nowrap px-3">{expanded ? "Items" : "Spa"}</ToggleGroupItem>
          <ToggleGroupItem value="accommodation_and_services" className="whitespace-nowrap px-3">Both</ToggleGroupItem>
        </ToggleGroup>
      </fieldset>
      {showItems ? (
        <fieldset className="-mt-2 grid min-w-0 gap-2" disabled={!expanded} aria-describedby={[shown("items") && `${id}-items-error`, `${id}-items-hint`].filter(Boolean).join(" ")}>
          <legend className="mb-2 text-xs font-normal text-muted-foreground">Items it covers</legend>
          <div id={`${id}-items`} tabIndex={-1} className="grid gap-2 outline-none sm:grid-cols-3">
            {COUPON_ITEM_KINDS.map((kind) => (
              <label
                key={kind}
                className="flex min-h-11 items-start gap-2 rounded-lg border border-border px-3 py-2 text-sm has-[:checked]:border-foreground/40 has-[:checked]:bg-muted/50 has-[:disabled]:opacity-70 has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring"
              >
                <input
                  type="checkbox"
                  checked={form.items.includes(kind)}
                  onChange={(event) => set("items", event.target.checked ? [...form.items, kind] : form.items.filter((item) => item !== kind))}
                  className="mt-0.5 size-4 accent-foreground"
                />
                <span className="min-w-0">
                  <span className="block font-medium text-foreground">{ITEM_CHOICES[kind].label}</span>
                  <span className="block text-xs text-muted-foreground">{ITEM_CHOICES[kind].hint}</span>
                </span>
              </label>
            ))}
          </div>
          <FieldHint id={`${id}-items-hint`}>
            {expanded ? "Excludes gift vouchers, packages, fees, custom charges, and manually priced products or add-ons." : "Item choices are switched off. Saving keeps the items it covers."}
          </FieldHint>
          {err("items")}
        </fieldset>
      ) : null}
      {showBranches ? (
        <fieldset className="-mt-2 grid gap-3" disabled={!expanded} aria-describedby={[shown("branches") && `${id}-branches-error`, !expanded && `${id}-branches-hint`].filter(Boolean).join(" ") || undefined}>
          <legend className="mb-2 text-xs font-normal text-muted-foreground">Branches</legend>
          <ToggleGroup variant="segmented" tone="subtle" value={form.allBranches ? "all" : "choose"} onValueChange={(value) => set("allBranches", value === "all")} aria-label="Branches" className="w-full">
            <ToggleGroupItem value="all">All branches</ToggleGroupItem><ToggleGroupItem value="choose">Choose branches</ToggleGroupItem>
          </ToggleGroup>
          {!form.allBranches ? (
            <div id={`${id}-branches`} tabIndex={-1} className="grid gap-2 outline-none sm:grid-cols-2 xl:grid-cols-3">
              {branchChoices.map((branch) => (
                <label
                  key={branch._id}
                  className="flex min-h-11 items-center gap-2 rounded-lg border border-border px-3 py-2 text-sm has-[:checked]:border-foreground/40 has-[:checked]:bg-muted/50 has-[:disabled]:opacity-70 has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring"
                >
                  <input
                    type="checkbox"
                    checked={form.branches.includes(branch._id)}
                    onChange={(event) => set("branches", event.target.checked ? [...form.branches, branch._id] : form.branches.filter((chosen) => chosen !== branch._id))}
                    className="size-4 accent-foreground"
                  />
                  <span className="min-w-0 font-medium text-foreground">{branch.name}</span>
                </label>
              ))}
            </div>
          ) : null}
          {!expanded ? <FieldHint id={`${id}-branches-hint`}>Branch limits are switched off. Saving keeps the branches it has.</FieldHint> : null}
          {err("branches")}
        </fieldset>
      ) : null}
      {savedLimits ? (
        <div className="-mt-2 grid gap-1.5">
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="justify-self-start"
            onClick={onRemoveLimits}
          >
            Remove item and branch limits
          </Button>
          <FieldHint>With these choices switched off, the coupon can only drop them: it then covers services at every branch, as before. Save to keep it.</FieldHint>
        </div>
      ) : null}
      {form.scope !== "services" ? (
        <fieldset className="-mt-2 grid gap-3" aria-describedby={shown("villas") ? `${id}-villas-error` : undefined}>
          <legend className="mb-2 text-xs font-normal text-muted-foreground">Villas</legend>
          <ToggleGroup variant="segmented" tone="subtle" value={form.allVillas ? "all" : "choose"} onValueChange={(value) => set("allVillas", value === "all")} aria-label="Villas" className="w-full">
            <ToggleGroupItem value="all">All villas</ToggleGroupItem><ToggleGroupItem value="choose">Choose villas</ToggleGroupItem>
          </ToggleGroup>
          {!form.allVillas ? (
            <div id={`${id}-villas`} tabIndex={-1} className="grid gap-2 outline-none sm:grid-cols-2 xl:grid-cols-3">
              {properties.map((property) => (
                <label
                  key={property._id}
                  className="flex min-h-11 items-start gap-2 rounded-lg border border-border px-3 py-2 text-sm has-[:checked]:border-foreground/40 has-[:checked]:bg-muted/50 has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring"
                >
                  <input
                    type="checkbox"
                    checked={form.villas.includes(property.slug)}
                    onChange={(event) =>
                      set("villas", event.target.checked ? [...form.villas, property.slug] : form.villas.filter((slug) => slug !== property.slug))
                    }
                    className="mt-0.5 size-4 accent-foreground"
                  />
                  <span className="min-w-0">
                    <span className="block font-medium text-foreground">{property.name}</span>
                    <span className="block text-xs text-muted-foreground">
                      {formatMoney(property.pricePerNight)} / night · up to {property.maxGuests}
                      {property.status !== "active" ? ` · ${property.status}` : ""}
                    </span>
                  </span>
                </label>
              ))}
            </div>
          ) : null}
          {err("villas")}
        </fieldset>
      ) : null}
    </>
  );
}

export function CouponMoreRules({
  id,
  form,
  rules,
  detail,
  liveCampaigns,
  moreOpen,
  onMoreOpenChange,
  disabled,
  set,
  field,
  shown,
  err,
}: {
  id: string;
  form: CouponForm;
  rules: ReturnType<typeof couponRulesFrom>;
  detail?: CouponDetail;
  liveCampaigns: CampaignOption[];
  moreOpen: boolean;
  onMoreOpenChange: (open: boolean) => void;
  disabled: boolean;
  set: FieldSetter;
  field: (key: keyof CouponFormErrors) => { id: string; "aria-invalid": boolean | undefined; "aria-describedby": string | undefined };
  shown: (key: keyof CouponFormErrors) => string | undefined;
  err: (key: keyof CouponFormErrors) => ReactNode;
}) {
  return (
    <Disclosure
      label="More"
      hint="campaign, dates, limits, terms"
      open={moreOpen}
      onOpenChange={onMoreOpenChange}
      className="border-t border-border pt-2"
      contentClassName="mt-2 grid gap-6"
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="grid content-start gap-2">
          <Label htmlFor={`${id}-campaign`}>Campaign</Label>
          <Select value={form.campaignId || NO_CAMPAIGN} onValueChange={(value) => set("campaignId", value === NO_CAMPAIGN ? "" : value)} disabled={disabled}>
            <SelectTrigger id={`${id}-campaign`} className="h-10 w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={NO_CAMPAIGN}>No campaign</SelectItem>
              {liveCampaigns.map((campaign) => (
                <SelectItem key={campaign._id} value={campaign._id}>
                  {campaign.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <FieldHint>Groups it with the campaign’s links in reports</FieldHint>
        </div>
        {form.kind === "percent" ? (
          <div className="grid content-start gap-2">
            <Label htmlFor={`${id}-maxSaving`}>Max saving</Label>
            <NumberField {...field("maxSaving")} prefix="฿" placeholder="No cap" value={form.maxSaving} onChange={(event) => set("maxSaving", event.target.value)} />
            {err("maxSaving")}
            <FieldHint id={`${id}-maxSaving-hint`}>Caps the discount on big bookings</FieldHint>
          </div>
        ) : null}
      </div>

      <Group id={`${id}-sec-dates`} title="Dates">
        <div className="grid gap-4 md:grid-cols-2">
          <DateWindow
            legend="Booking window"
            hint="When the booking or sale is made"
            fromId={`${id}-bookFrom`}
            toId={`${id}-bookTo`}
            fromLabel="Opens"
            toLabel="Closes"
            from={form.bookFrom}
            to={form.bookTo}
            onFrom={(value) => set("bookFrom", value)}
            onTo={(value) => set("bookTo", value)}
            error={shown("bookTo")}
            disabled={disabled}
          />
          <DateWindow
            legend="Stay or treatment window"
            hint="Every night or treatment falls inside"
            fromId={`${id}-stayFrom`}
            toId={`${id}-stayTo`}
            fromLabel="From"
            toLabel="Until"
            from={form.stayFrom}
            to={form.stayTo}
            onFrom={(value) => set("stayFrom", value)}
            onTo={(value) => set("stayTo", value)}
            error={shown("stayTo")}
            disabled={disabled}
          />
        </div>
        <p className="text-xs text-muted-foreground">Inclusive, Asia/Bangkok time · empty means no limit</p>
      </Group>

      <Group id={`${id}-sec-limits`} title="Minimums and limits">
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="grid content-start gap-2">
            <Label htmlFor={`${id}-minSubtotal`}>Minimum eligible spend</Label>
            <NumberField {...field("minSubtotal")} prefix="฿" placeholder="None" value={form.minSubtotal} onChange={(event) => set("minSubtotal", event.target.value)} />
            {err("minSubtotal")}
            <FieldHint id={`${id}-minSubtotal-hint`}>Counts the covered items only</FieldHint>
          </div>
          {form.scope !== "services" ? (
            <div className="grid content-start gap-2">
              <Label htmlFor={`${id}-minNights`}>Minimum nights</Label>
              <NumberField {...field("minNights")} placeholder="None" value={form.minNights} onChange={(event) => set("minNights", event.target.value)} />
              {err("minNights")}
              <FieldHint id={`${id}-minNights-hint`}>Shorter stays keep the direct offer</FieldHint>
            </div>
          ) : null}
          <div className="grid content-start gap-2">
            <Label htmlFor={`${id}-usageLimit`}>Total uses</Label>
            <NumberField {...field("usageLimit")} placeholder="No limit" value={form.usageLimit} onChange={(event) => set("usageLimit", event.target.value)} />
            {err("usageLimit")}
            <FieldHint id={`${id}-usageLimit-hint`}>{detail ? `${detail.used.toLocaleString("en-US")} used so far` : "Paid bookings and sales"}</FieldHint>
          </div>
          <div className="grid content-start gap-2">
            <Label htmlFor={`${id}-budget`}>Discount budget</Label>
            <NumberField {...field("budget")} prefix="฿" placeholder="No budget" value={form.budget} onChange={(event) => set("budget", event.target.value)} />
            {err("budget")}
            <FieldHint id={`${id}-budget-hint`}>
              {detail ? `${formatMoney(detail.discountGranted)} given so far · ` : ""}New checkouts stop at this amount
            </FieldHint>
          </div>
        </div>
      </Group>

      <Group
        id={`${id}-sec-terms`}
        title="Customer terms"
        aside={
          <Button type="button" variant="outline" size="sm" onClick={() => set("terms", generatedTerms(rules))}>
            <Wand2 aria-hidden className="size-4" />
            Write from rules
          </Button>
        }
      >
        <Label htmlFor={`${id}-terms`} className="sr-only">
          Customer terms
        </Label>
        <Textarea
          id={`${id}-terms`}
          rows={4}
          value={form.terms}
          onChange={(event) => set("terms", event.target.value)}
          placeholder={generatedTerms(rules)}
          className="leading-relaxed"
        />
        <FieldHint>Shown at checkout, on the QR card and receipts · empty uses the placeholder</FieldHint>
      </Group>
    </Disclosure>
  );
}

function DateWindow({
  legend,
  hint,
  fromId,
  toId,
  fromLabel,
  toLabel,
  from,
  to,
  onFrom,
  onTo,
  error,
  disabled,
}: {
  legend: string;
  hint: string;
  fromId: string;
  toId: string;
  fromLabel: string;
  toLabel: string;
  from: string;
  to: string;
  onFrom: (value: string) => void;
  onTo: (value: string) => void;
  error?: string;
  disabled?: boolean;
}) {
  return (
    <fieldset className="grid min-w-0 content-start gap-2">
      <legend className="mb-2 text-sm font-medium text-foreground">{legend}</legend>
      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,9.5rem),1fr))] gap-2">
        <div className="grid min-w-0 gap-1.5">
          <Label htmlFor={fromId} className="text-xs text-muted-foreground">
            {fromLabel}
          </Label>
          <DatePicker className="min-h-11 px-2" id={fromId} value={from} onValueChange={onFrom} clearable placeholder="Any time" disabled={disabled} />
        </div>
        <div className="grid min-w-0 gap-1.5">
          <Label htmlFor={toId} className="text-xs text-muted-foreground">
            {toLabel}
          </Label>
          <DatePicker
            className="min-h-11 px-2"
            id={toId}
            value={to}
            onValueChange={onTo}
            min={from || undefined}
            clearable
            placeholder="No end"
            disabled={disabled}
            aria-invalid={error ? true : undefined}
            aria-describedby={error ? `${toId}-error` : undefined}
          />
        </div>
      </div>
      <FieldError id={`${toId}-error`}>{error}</FieldError>
      <FieldHint>{hint}</FieldHint>
    </fieldset>
  );
}
