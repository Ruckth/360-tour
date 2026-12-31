import { Menu } from "@base-ui/react/menu";
import type { TagColor } from "convex/shared/customerTags";
import { ArrowDownUp, Check, ChevronDown, Plus, Tags, X } from "lucide-react";
import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { TagChip } from "@/components/ui/tag-chip";
import { cn } from "@/lib/utils";
import { birthdayLabel, CONSENT_OPTIONS, filterPills, TIER_OPTIONS, type UrlFilters } from "./customer-filters";

type ListedTag = { _id: string; name: string; color: TagColor; customers?: number };

const triggerClass = "inline-flex min-h-9 shrink-0 items-center gap-1.5 rounded-full border px-3 text-sm font-semibold whitespace-nowrap outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:min-h-11";
const itemClass = "flex min-h-10 w-full cursor-default items-center gap-2 rounded-md px-2 text-left text-sm font-medium outline-none select-none data-highlighted:bg-muted data-disabled:pointer-events-none data-disabled:opacity-45 pointer-coarse:min-h-11";
const popupClass = "max-h-(--available-height) w-[min(18rem,calc(100vw-1rem))] overflow-y-auto rounded-xl border border-border bg-popover p-1 text-popover-foreground shadow-xl outline-none";
const labelClass = "px-2 pt-2 pb-1 text-[0.7rem] font-semibold tracking-wide text-muted-foreground uppercase";

/** A filter dropdown: dashed while empty, solid with what is chosen. Its checkboxes keep it open. */
function FilterMenu({ label, active, icon, children }: { label: string; active: boolean; icon?: ReactNode; children: ReactNode }) {
  return (
    <Menu.Root>
      <Menu.Trigger className={cn(triggerClass, active ? "border-border bg-card text-foreground" : "border-dashed border-border text-muted-foreground")}>
        {icon}{label}<ChevronDown aria-hidden className="size-3.5" />
      </Menu.Trigger>
      <Menu.Portal>
        <Menu.Positioner className="z-50 outline-none" align="start" sideOffset={6}>
          <Menu.Popup aria-label={label} className={popupClass}>{children}</Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  );
}

function CheckItem({ checked, onChange, children }: { checked: boolean; onChange: (checked: boolean) => void; children: ReactNode }) {
  return (
    <Menu.CheckboxItem checked={checked} onCheckedChange={onChange} closeOnClick={false} className={itemClass}>
      <span aria-hidden className="flex size-4 shrink-0 items-center justify-center rounded border border-input">
        <Menu.CheckboxItemIndicator><Check className="size-3.5" /></Menu.CheckboxItemIndicator>
      </span>
      {children}
    </Menu.CheckboxItem>
  );
}

const toggle = <T,>(list: readonly T[] | undefined, value: T, on: boolean) => on ? [...new Set([...(list ?? []), value])] : (list ?? []).filter((item) => item !== value);

/**
 * The filters that combine with the view (Customers redesign PR 3): Tags (has any / has all), Tier,
 * and More (Has unpaid for staff who see money, a birthday this month or next, consent per channel for staff who
 * see consent). Each change goes to the URL (`onChange`). A filter the viewer's lens forbids is never
 * offered. Active filters show as removable pills, with Clear all.
 */
export function DirectoryFilterBar({ filters, onChange, today, tags, tagsView, money, consent }: {
  filters: UrlFilters;
  onChange: (filters: UrlFilters) => void;
  /** The resort day: the two birthday months are named from it. */
  today: string;
  /** The active tags (listTags), or undefined while they load. */
  tags: readonly ListedTag[] | undefined;
  tagsView: boolean;
  money: boolean;
  consent: boolean;
}) {
  const chosenTags = filters.tags ?? [];
  const names = new Map((tags ?? []).map((tag) => [tag._id, tag.name]));
  const pills = filterPills(filters, names, today);
  const more = (filters.unpaid ? 1 : 0) + (filters.birthday ? 1 : 0) + (filters.consent?.length ?? 0);
  return (
    <div className="grid gap-2">
      <div role="group" aria-label="Filters" className="-mx-1 flex items-center gap-2 overflow-x-auto px-1 pb-1">
        {tagsView ? (
          <FilterMenu label={chosenTags.length ? `Tags · ${chosenTags.length}` : "Tags"} active={chosenTags.length > 0} icon={<Tags aria-hidden className="size-3.5" />}>
            <Menu.RadioGroup value={filters.tagMode ?? "any"} onValueChange={(mode) => onChange({ ...filters, tagMode: mode === "all" ? "all" : undefined })} className="mx-1 mt-1 mb-1.5 grid grid-cols-2 gap-0.5 rounded-lg bg-muted p-0.5">
              {(["any", "all"] as const).map((mode) => (
                <Menu.RadioItem key={mode} value={mode} closeOnClick={false} className="flex min-h-8 cursor-default items-center justify-center rounded-md px-2 text-xs font-semibold text-muted-foreground outline-none data-checked:bg-card data-checked:text-foreground data-checked:shadow-sm data-highlighted:ring-2 data-highlighted:ring-ring pointer-coarse:min-h-11">
                  {mode === "any" ? "Has any" : "Has all"}
                </Menu.RadioItem>
              ))}
            </Menu.RadioGroup>
            {tags === undefined ? <p className="px-2 py-2 text-sm text-muted-foreground">Loading tags…</p>
              : tags.length === 0 ? <p className="px-2 py-2 text-sm text-muted-foreground">No tags yet.</p>
              : tags.map((tag) => (
                <CheckItem key={tag._id} checked={chosenTags.includes(tag._id)} onChange={(on) => onChange({ ...filters, tags: toggle(filters.tags, tag._id, on) })}>
                  <TagChip name={tag.name} color={tag.color} />
                  {tag.customers === undefined ? null : <span className="ml-auto shrink-0 text-xs text-muted-foreground tabular-nums">{tag.customers >= 1000 ? "1,000+" : tag.customers}</span>}
                </CheckItem>
              ))}
          </FilterMenu>
        ) : null}
        <FilterMenu label={filters.tiers?.length ? `Tier · ${filters.tiers.length}` : "Tier"} active={Boolean(filters.tiers?.length)}>
          {TIER_OPTIONS.map((tier) => (
            <CheckItem key={tier.value} checked={Boolean(filters.tiers?.includes(tier.value))} onChange={(on) => onChange({ ...filters, tiers: toggle(filters.tiers, tier.value, on) })}>
              {tier.label}
            </CheckItem>
          ))}
        </FilterMenu>
        <FilterMenu label={more ? `More · ${more}` : "More"} active={more > 0} icon={<Plus aria-hidden className="size-3.5" />}>
          {money ? (
            <Menu.Group>
              <Menu.GroupLabel className={labelClass}>Money</Menu.GroupLabel>
              <CheckItem checked={Boolean(filters.unpaid)} onChange={(on) => onChange({ ...filters, unpaid: on ? true : undefined })}>Has unpaid bills</CheckItem>
            </Menu.Group>
          ) : null}
          <Menu.Group>
            <Menu.GroupLabel className={labelClass}>Occasions</Menu.GroupLabel>
            {([true, "next"] as const).map((month) => (
              <CheckItem key={String(month)} checked={filters.birthday === month} onChange={(on) => onChange({ ...filters, birthday: on ? month : undefined })}>{birthdayLabel(month, today)}</CheckItem>
            ))}
          </Menu.Group>
          {consent ? (
            <Menu.Group>
              <Menu.GroupLabel className={labelClass}>Marketing consent</Menu.GroupLabel>
              {CONSENT_OPTIONS.map((channel) => (
                <CheckItem key={channel.value} checked={Boolean(filters.consent?.includes(channel.value))} onChange={(on) => onChange({ ...filters, consent: toggle(filters.consent, channel.value, on) })}>
                  {channel.label}
                </CheckItem>
              ))}
            </Menu.Group>
          ) : null}
        </FilterMenu>
      </div>
      {pills.length ? (
        <ul aria-label="Active filters" className="flex flex-wrap items-center gap-1.5">
          {pills.map((pill) => (
            <li key={pill.key} className="inline-flex min-h-8 max-w-full items-center gap-1 rounded-full border border-border bg-card py-0.5 ps-3 pe-1 text-xs font-semibold">
              <span className="min-w-0 [overflow-wrap:anywhere]">{pill.label}</span>
              <button type="button" aria-label={`Remove filter ${pill.label}`} onClick={() => onChange(pill.without)} className="relative grid size-6 shrink-0 place-items-center rounded-full bg-muted after:absolute after:-inset-1.5 after:content-[''] hover:bg-muted-foreground/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:after:-inset-2.5">
                <X aria-hidden className="size-3.5" />
              </button>
            </li>
          ))}
          <li><Button variant="ghost" size="sm" onClick={() => onChange({})}>Clear all</Button></li>
        </ul>
      ) : null}
    </div>
  );
}

export type SortChoice = { value: string; label: string };

/** "Sort: Newest first ▾": the order of the All list, as a menu of choices. */
export function SortMenu({ value, options, onChange, disabled, note }: { value: string; options: readonly SortChoice[]; onChange: (value: string) => void; disabled?: boolean; note?: string }) {
  const current = options.find((option) => option.value === value)?.label ?? options[0]?.label;
  return (
    <Menu.Root>
      <Menu.Trigger disabled={disabled} title={note} className={cn(triggerClass, "max-w-full shrink border-border bg-card text-start text-foreground disabled:opacity-50")}>
        <ArrowDownUp aria-hidden className="size-3.5" />Sort: {current}<ChevronDown aria-hidden className="size-3.5" />
      </Menu.Trigger>
      <Menu.Portal>
        <Menu.Positioner className="z-50 outline-none" align="end" sideOffset={6}>
          <Menu.Popup aria-label="Sort" className={popupClass}>
            <Menu.RadioGroup value={value} onValueChange={(next) => onChange(String(next))}>
              {options.map((option) => (
                <Menu.RadioItem key={option.value} value={option.value} closeOnClick className={itemClass}>
                  <span aria-hidden className="flex size-4 shrink-0 items-center justify-center"><Menu.RadioItemIndicator><Check className="size-4" /></Menu.RadioItemIndicator></span>
                  {option.label}
                </Menu.RadioItem>
              ))}
            </Menu.RadioGroup>
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  );
}
