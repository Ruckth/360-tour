import type { api } from "convex/_generated/api";
import type { FunctionReturnType } from "convex/server";
import { BedDouble, CornerDownLeft, ReceiptText, Search } from "lucide-react";
import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from "react";
import { Input } from "@/components/ui/input";
import { TagChip } from "@/components/ui/tag-chip";
import { cn } from "@/lib/utils";
import { contactLabel, initials } from "./customer-ui";
import { TierBadge } from "./TierBadge";

export type Suggestions = FunctionReturnType<typeof api.pos.customerSearch.customerSuggest>;
type Option =
  | { kind: "customer"; key: string; hit: Suggestions["customers"][number] }
  | { kind: "tag"; key: string; hit: Suggestions["tags"][number] }
  | { kind: "record"; key: string; hit: Suggestions["records"][number] }
  | { kind: "all"; key: string };

/** The options in the order the arrow keys move through them: Customers, Filter by tag, Bookings & bills, then Show all. */
function optionsOf(suggestions: Suggestions | undefined): Option[] {
  if (!suggestions) return [];
  const options: Option[] = [
    ...suggestions.customers.map((hit): Option => ({ kind: "customer", key: `c:${hit._id}`, hit })),
    ...suggestions.tags.map((hit): Option => ({ kind: "tag", key: `t:${hit._id}`, hit })),
    ...suggestions.records.map((hit): Option => ({ kind: "record", key: `r:${hit.key}`, hit })),
  ];
  return suggestions.customers.length ? [...options, { kind: "all", key: "all" }] : options;
}

/**
 * The directory's search box: one box for a name, a phone ending (4+ digits), a full phone, an email,
 * a booking or bill number, or `#tag`, announced as a combobox. While staff type, the list below
 * searches as before, and grouped suggestions say why each customer matched; ↑ ↓ move through them,
 * Enter picks one (or, with none picked, keeps the full results), Esc closes them. The suggestions sit
 * in the page flow above the list, so the rows never hide under them.
 */
export function CustomerSearch({ value, onChange, open, onOpenChange, search, suggestions, inputRef, hint, onCustomer, onTag, onList }: {
  value: string;
  onChange: (value: string) => void;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The search the suggestions are for (debounced, 2+ characters). */
  search: string;
  suggestions: Suggestions | undefined;
  inputRef: RefObject<HTMLInputElement | null>;
  hint: ReactNode;
  onCustomer: (customerId: string) => void;
  onTag: (tagId: string) => void;
  /** ↓ with nothing suggested: on to the first row of the list below. */
  onList?: () => void;
}) {
  const id = useId();
  const listId = `${id}-suggestions`;
  const wrapper = useRef<HTMLDivElement>(null);
  const pointerDown = useRef(false);
  const [active, setActive] = useState(-1);
  // New suggestions (another search, or a live update) clear the highlight, so Enter can't open a customer that moved into its place.
  const [shown, setShown] = useState(suggestions);
  if (shown !== suggestions) {
    setShown(suggestions);
    setActive(-1);
  }
  const options = open && search ? optionsOf(suggestions) : [];
  const expanded = options.length > 0;
  const selected = active < options.length ? active : -1;
  const optionId = (index: number) => `${id}-option-${index}`;

  // Closing on a click outside (not on pointer down): a row clicked below keeps its place until its click lands.
  useEffect(() => {
    if (!open) return;
    const down = () => { pointerDown.current = true; };
    const up = () => { pointerDown.current = false; };
    const click = (event: MouseEvent) => { if (!wrapper.current?.contains(event.target as Node)) onOpenChange(false); };
    document.addEventListener("pointerdown", down, true);
    document.addEventListener("pointerup", up, true);
    document.addEventListener("click", click);
    return () => {
      document.removeEventListener("pointerdown", down, true);
      document.removeEventListener("pointerup", up, true);
      document.removeEventListener("click", click);
    };
  }, [open, onOpenChange]);

  function pick(option: Option | undefined) {
    if (!option) return;
    onOpenChange(false);
    setActive(-1);
    if (option.kind === "customer") onCustomer(option.hit._id);
    else if (option.kind === "record") onCustomer(option.hit.customerId);
    else if (option.kind === "tag") onTag(option.hit._id);
  }

  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      if (!open) onOpenChange(true);
      if (!options.length) {
        if (event.key === "ArrowDown" && !search && onList) {
          event.preventDefault();
          onList();
        }
        return;
      }
      event.preventDefault();
      const step = event.key === "ArrowDown" ? 1 : -1;
      setActive(selected === -1 ? (step === 1 ? 0 : options.length - 1) : (selected + step + options.length) % options.length);
    } else if (event.key === "Enter") {
      event.preventDefault();
      if (selected >= 0) pick(options[selected]);
      else onOpenChange(false);
    } else if (event.key === "Escape" && expanded) {
      event.preventDefault();
      onOpenChange(false);
      setActive(-1);
    }
  }

  const renderOption = (option: Option, index: number, className?: string) => (
    <div
            key={option.key}
            id={optionId(index)}
            role="option"
            aria-selected={index === selected}
            // Keeps focus in the box, so typing and the arrow keys carry on after a click.
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => pick(option)}
            onMouseMove={() => { if (index !== selected) setActive(index); }}
            className={cn("flex min-h-10 cursor-pointer items-center gap-2.5 rounded-md px-2 py-1.5 text-sm pointer-coarse:min-h-11", index === selected && "bg-muted", className)}
          >
            <OptionBody option={option} />
          </div>
  );
  const group = (kind: Exclude<Option["kind"], "all">, heading: string) => {
    const items = options.map((option, index) => ({ option, index })).filter(({ option }) => option.kind === kind);
    if (!items.length) return null;
    return (
      <div role="group" aria-labelledby={`${id}-${kind}`} className="grid gap-0.5">
        <div id={`${id}-${kind}`} role="presentation" className="px-2 pt-2 pb-1 text-[0.7rem] font-semibold tracking-wide text-muted-foreground uppercase">{heading}</div>
        {items.map(({ option, index }) => renderOption(option, index))}
      </div>
    );
  };
  const showAll = options.length - 1;

  return (
    <div
      ref={wrapper}
      className="grid min-w-0 gap-1"
      onBlur={(event) => {
        // Tabbing away closes the suggestions; a pointer leaves that to the click.
        if (!pointerDown.current && !wrapper.current?.contains(event.relatedTarget as Node | null)) onOpenChange(false);
      }}
    >
      <div className="relative min-w-0">
        <Search aria-hidden className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
        <Input
          ref={inputRef}
          type="search"
          role="combobox"
          aria-label="Search customers by name, phone or email"
          aria-expanded={expanded}
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={selected >= 0 ? optionId(selected) : undefined}
          aria-describedby={hint ? `${id}-hint` : `${id}-keys`}
          autoComplete="off"
          value={value}
          maxLength={200}
          placeholder="Search customers"
          onChange={(event) => { onChange(event.target.value); onOpenChange(true); setActive(-1); }}
          onKeyDown={onKeyDown}
          className="h-11 pl-9 sm:pr-10"
        />
        <kbd aria-hidden className="pointer-events-none absolute right-3 top-1/2 hidden -translate-y-1/2 rounded border border-border px-1.5 text-[0.7rem] font-semibold text-muted-foreground sm:block">/</kbd>
      </div>
      <p id={`${id}-keys`} className="sr-only">Name, last 4 or more phone digits, email, booking or bill number, or a tag. Down arrow walks the list. Press slash to come back here.</p>
      {hint ? <p id={`${id}-hint`} className="text-xs text-muted-foreground">{hint}</p> : null}
      <div id={listId} role="listbox" aria-label="Suggestions" hidden={!expanded} className="grid gap-1 rounded-xl border border-border bg-popover p-1.5 shadow-sm">
        {group("customer", "Customers")}
        {group("tag", "Filter by tag")}
        {group("record", "Bookings & bills")}
        {/* A direct child of the listbox (options and groups only), set apart by its own top border. */}
        {options[showAll]?.kind === "all" ? renderOption(options[showAll], showAll, "mt-0.5 rounded-t-none border-t border-border pt-2") : null}
      </div>
    </div>
  );
}

function OptionBody({ option }: { option: Option }) {
  switch (option.kind) {
    case "customer": return (<>
      <span aria-hidden className="grid size-7 shrink-0 place-items-center rounded-full bg-muted text-[0.7rem] font-semibold">{initials(option.hit.name)}</span>
      <span className="min-w-0 font-semibold [overflow-wrap:anywhere]">{option.hit.name}</span>
      <TierBadge tier={option.hit.tier} />
      <span className="ml-auto shrink-0 text-xs text-muted-foreground">{option.hit.why}<span className="sr-only"> · {contactLabel(option.hit.contact)}</span></span>
    </>);
    case "tag": return (<>
      <TagChip name={option.hit.name} color={option.hit.color} />
      {option.hit.customers === undefined ? null : <span className="ml-auto shrink-0 text-xs text-muted-foreground">{option.hit.customers === 1 ? "1 customer" : `${option.hit.customers.toLocaleString("en")} customers`}</span>}
    </>);
    case "record": {
      const Icon = option.hit.kind === "booking" ? BedDouble : ReceiptText;
      return (<>
        <span aria-hidden className="grid size-7 shrink-0 place-items-center rounded-md bg-muted"><Icon className="size-4" /></span>
        <span className="min-w-0 font-semibold [overflow-wrap:anywhere]">{option.hit.label}</span>
        <span className="ml-auto min-w-0 text-xs text-muted-foreground [overflow-wrap:anywhere]">{option.hit.customerName}{option.hit.archived ? " (archived)" : ""} · {option.hit.why}</span>
      </>);
    }
    case "all": return (<>
      <CornerDownLeft aria-hidden className="size-4 shrink-0 text-muted-foreground" />
      <span className="text-muted-foreground">Show all results in the list</span>
    </>);
  }
}
