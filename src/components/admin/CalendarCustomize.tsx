import { ArrowDown, ArrowUp, GripVertical, SlidersHorizontal } from "lucide-react";
import { useState, type KeyboardEvent, type PointerEvent, type RefObject } from "react";
import { CALENDAR_DENSITIES, type CalendarColorBy, type CalendarDensity } from "convex/shared/calendarColors";
import { Button } from "@/components/ui/button";
import { Popover, PopoverAnchor, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { useTranslations } from "use-intl";
import { dropColumn, moveColumn } from "@/lib/admin/calendar-colors";
import { cn } from "@/lib/utils";

export type LegendItem = { id: string; label: string; color: string };
export type CustomizeColumn = { id: string; label: string; color: string };

/** One row of pressed/unpressed buttons: a single choice that screen readers announce as pressed. */
function PressedChoice<T extends string>({ label, value, options, onChange }: {
  label: string;
  value: T;
  options: Array<{ value: T; label: string }>;
  onChange: (value: T) => void;
}) {
  return (
    <div role="group" aria-label={label} className="grid auto-cols-fr grid-flow-col gap-1 rounded-lg bg-muted p-1">
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          aria-pressed={value === option.value}
          onClick={() => onChange(option.value)}
          className="min-h-9 rounded-md px-2 text-[13px] font-medium text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring aria-pressed:bg-background aria-pressed:text-foreground aria-pressed:shadow-sm pointer-coarse:min-h-11 pointer-coarse:text-sm"
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

/** Swatch + label for each colour in use, so the colours read at a glance. */
export function CalendarLegend({ items, className }: { items: LegendItem[]; className?: string }) {
  const t = useTranslations("Commerce.calendar");
  if (!items.length) return null;
  return (
    <ul aria-label={t("legend")} className={cn("flex flex-wrap items-center gap-x-3 gap-y-1.5 text-xs text-muted-foreground", className)}>
      {items.map((item) => (
        <li key={item.id} className="flex min-w-0 items-center gap-1.5">
          <span aria-hidden className="size-3 shrink-0 rounded-sm" style={{ backgroundColor: item.color }} />
          <span className="truncate">{item.label}</span>
        </li>
      ))}
    </ul>
  );
}

/**
 * The calendar's layout controls in one popover beside the filters: what colour means, the zoom,
 * and which columns show in which order. Any change is one tap once the popover is open.
 */
export function CalendarCustomize({ colorBy, colorByOptions, onColorBy, density, onDensity, legend, columns, columnsTitle, hidden, onColumns, onReset, customised, error, disabled, lockedVisible, lockedNote, menu }: {
  colorBy: CalendarColorBy;
  colorByOptions: Array<{ value: CalendarColorBy; label: string }>;
  onColorBy: (value: CalendarColorBy) => void;
  density: CalendarDensity;
  onDensity: (value: CalendarDensity) => void;
  legend: LegendItem[];
  /** Every column in the person's order, hidden ones included. */
  columns: CustomizeColumn[];
  columnsTitle: string;
  hidden: ReadonlySet<string>;
  onColumns: (next: { columnOrder?: string[]; hiddenColumns?: string[] }) => void;
  onReset: () => void;
  customised: boolean;
  error?: string;
  /** Until this person's saved layout has loaded, nothing can be changed. */
  disabled?: boolean;
  /** A filter decides which columns show (one villa): the ticks show it and can't be changed. */
  lockedVisible?: ReadonlySet<string>;
  lockedNote?: string;
  /** Opened from a menu item (phones): no button of its own, it hangs from the menu's and gives the focus back there. */
  menu?: { open: boolean; onOpenChange: (open: boolean) => void; button: RefObject<HTMLButtonElement | null> };
}) {
  const t = useTranslations("Commerce.calendar");
  const ids = columns.map((column) => column.id);
  const [dragging, setDragging] = useState<string | null>(null);
  const [over, setOver] = useState<string | null>(null);
  const visible = (id: string) => (lockedVisible ? lockedVisible.has(id) : !hidden.has(id));
  const shown = columns.filter((column) => visible(column.id)).length;

  const move = (id: string, step: number) => onColumns({ columnOrder: moveColumn(ids, id, step) });
  const toggle = (id: string, visible: boolean) => {
    const next = new Set(hidden);
    if (visible) next.delete(id);
    else next.add(id);
    onColumns({ hiddenColumns: [...next] });
  };
  const handleKey = (event: KeyboardEvent, id: string) => {
    const step = event.key === "ArrowUp" ? -1 : event.key === "ArrowDown" ? 1 : 0;
    if (!step) return;
    event.preventDefault();
    move(id, step);
  };
  // Pointer drag works for mouse, pen and touch alike; the handle captures the pointer.
  // The row under the pointer, or null when it is outside the list.
  const rowAt = (event: PointerEvent) =>
    document.elementFromPoint(event.clientX, event.clientY)?.closest<HTMLElement>("[data-column-id]")?.dataset.columnId ?? null;
  const dragMove = (event: PointerEvent) => {
    if (dragging) setOver(rowAt(event));
  };
  // The drop target is resolved where the pointer is released; released outside a row, nothing moves.
  const dragEnd = (event: PointerEvent | null) => {
    const target = event ? rowAt(event) : null;
    if (dragging && target && target !== dragging) onColumns({ columnOrder: dropColumn(ids, dragging, target) });
    setDragging(null);
    setOver(null);
  };

  return (
    <Popover open={menu?.open} onOpenChange={menu?.onOpenChange}>
      {menu ? <PopoverAnchor virtualRef={menu.button as RefObject<HTMLButtonElement>} /> : <PopoverTrigger asChild>
        <Button size="sm" variant="ghost" aria-label={t("customise")} data-testid="calendar-customise" disabled={disabled}>
          <SlidersHorizontal aria-hidden className="size-4" />
          <span className="hidden lg:inline">{t("customise")}</span>
        </Button>
      </PopoverTrigger>}
      <PopoverContent
        align="end"
        // The menu gives its button the focus as it closes; that is not a reason to close this again.
        onFocusOutside={menu ? (event) => { if (event.target === menu.button.current) event.preventDefault(); } : undefined}
        onCloseAutoFocus={menu ? (event) => { event.preventDefault(); menu.button.current?.focus(); } : undefined}
        className="grid grid-cols-[minmax(0,1fr)] max-h-[min(40rem,75dvh,var(--radix-popover-content-available-height))] w-[min(21rem,calc(100vw-2rem))] gap-4 overflow-y-auto p-3" aria-label={t("title")}>
        <section className="grid gap-2">
          <h3 className="admin-eyebrow px-1">{t("colourBy")}</h3>
          <PressedChoice label={t("colourBy")} value={colorBy} options={colorByOptions} onChange={onColorBy} />
          <CalendarLegend items={legend} className="px-1" />
        </section>
        <section className="grid gap-2">
          <h3 className="admin-eyebrow px-1">{t("zoom")}</h3>
          <PressedChoice
            label={t("zoom")}
            value={density}
            options={CALENDAR_DENSITIES.map((value) => ({ value, label: t(`densities.${value}`) }))}
            onChange={onDensity}
          />
        </section>
        {columns.length ? (
          <section className="grid grid-cols-[minmax(0,1fr)] gap-1">
            <div className="flex items-baseline justify-between gap-2 px-1">
              <h3 className="admin-eyebrow">{columnsTitle}</h3>
              <span className="text-xs text-muted-foreground">{t("shown", { count: shown, max: columns.length })}</span>
            </div>
            <p className="px-1 text-xs text-muted-foreground">{lockedVisible ? lockedNote : t("columnsHint")}</p>
            <ul aria-label={columnsTitle} className="grid grid-cols-[minmax(0,1fr)]">
              {columns.map((column, index) => (
                <li
                  key={column.id}
                  data-column-id={column.id}
                  className={cn("flex min-h-11 items-center gap-1 rounded-md pe-1", dragging === column.id && "bg-muted", over === column.id && dragging && dragging !== column.id && "shadow-[inset_0_2px_0_var(--color-ring)]")}
                >
                  <button
                    type="button"
                    aria-label={t("drag", { name: column.label })}
                    aria-describedby="calendar-columns-keys"
                    disabled={Boolean(lockedVisible)}
                    className="flex size-11 shrink-0 cursor-grab touch-none disabled:cursor-default disabled:opacity-50 items-center justify-center rounded-md text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring active:cursor-grabbing"
                    onKeyDown={(event) => handleKey(event, column.id)}
                    onPointerDown={(event) => {
                      event.currentTarget.setPointerCapture(event.pointerId);
                      setDragging(column.id);
                      setOver(column.id);
                    }}
                    onPointerMove={dragMove}
                    onPointerUp={dragEnd}
                    onPointerCancel={() => dragEnd(null)}
                  >
                    <GripVertical aria-hidden className="size-4" />
                  </button>
                  <label className="flex min-h-11 min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-md px-1 text-sm focus-within:ring-2 focus-within:ring-ring">
                    <input
                      type="checkbox"
                      className="size-4 shrink-0 accent-foreground"
                      checked={visible(column.id)}
                      disabled={Boolean(lockedVisible)}
                      onChange={(event) => toggle(column.id, event.target.checked)}
                    />
                    <span aria-hidden className="size-3 shrink-0 rounded-full" style={{ backgroundColor: column.color }} />
                    <span className="truncate">{column.label}</span>
                  </label>
                  <Button type="button" size="icon" variant="ghost" className="size-9 shrink-0 pointer-coarse:size-11" disabled={index === 0 || Boolean(lockedVisible)} aria-label={t("moveUp", { name: column.label })} onClick={() => move(column.id, -1)}>
                    <ArrowUp aria-hidden className="size-4" />
                  </Button>
                  <Button type="button" size="icon" variant="ghost" className="size-9 shrink-0 pointer-coarse:size-11" disabled={index === columns.length - 1 || Boolean(lockedVisible)} aria-label={t("moveDown", { name: column.label })} onClick={() => move(column.id, 1)}>
                    <ArrowDown aria-hidden className="size-4" />
                  </Button>
                </li>
              ))}
            </ul>
            <p id="calendar-columns-keys" className="sr-only">{t("dragKeys")}</p>
          </section>
        ) : null}
        <div className="flex items-center justify-between gap-2 border-t border-border pt-3">
          <p className="text-xs text-muted-foreground">{t("followsYou")}</p>
          <Button type="button" size="sm" variant="ghost" disabled={!customised} onClick={onReset}>{t("reset")}</Button>
        </div>
        {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
      </PopoverContent>
    </Popover>
  );
}
