import { format } from "date-fns";
import { ChevronDown, SearchIcon, X } from "lucide-react";
import { useRef, type ReactNode } from "react";
import {
  useEventCalendarNavigation,
  useEventCalendarSettings,
  useEventCalendarView,
} from "@/components/reui/event-calendar/event-calendar";
import {
  EventCalendarDatePicker,
  EventCalendarNavNext,
  EventCalendarNavPrev,
  EventCalendarNavToday,
  EventCalendarTitle,
} from "@/components/reui/event-calendar/event-calendar-nav";
// eslint-disable-next-line no-restricted-imports -- EventCalendar navigation consumes this Base UI provider.
import { TooltipProvider } from "@/components/reui/ui/tooltip";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { toZoned } from "@/components/reui/event-calendar/event-calendar-lib";
import { useIsMobile } from "@/hooks/use-mobile";
import { cn } from "@/lib/utils";
import { Spinner } from "@/components/ui/spinner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { PaneHeader } from "@/components/ui/layout/pane-header";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { useTranslations } from "use-intl";

/**
 * Phones get date navigation and a compact view picker; tablets share the segmented header. `compact` is one row on
 * a phone: its page puts the views in its ⋯ menu. Only the primary action looks like a button; the rest is flat.
 */
export function AdminCalendarHeader({
  children,
  compact = false,
  primaryAction,
  search,
  layoutLoading = false,
  bare = false,
}: {
  children?: ReactNode;
  compact?: boolean;
  /** One row with the days and the views only, while a booking is in the hand. */
  bare?: boolean;
  primaryAction?: ReactNode;
  search?: ReactNode;
  /** The person's saved view is still loading: the view switch waits rather than drop a choice. */
  layoutLoading?: boolean;
}) {
  const { view, viewName } = useViews();
  const { title, date, activeRange } = useEventCalendarNavigation();
  const { i18n, timeZone } = useEventCalendarSettings();
  const oneRow = useIsMobile(640) && compact;
  const [first, last] = [activeRange.start, new Date(activeRange.end.getTime() - 1)].map((day) => toZoned(day, timeZone));
  const shortTitle = view === "week" || view === "days"
    ? `${format(first, first.getMonth() === last.getMonth() ? "d" : "d MMM")}–${format(last, "d MMM")}`
    : format(toZoned(date, timeZone), compact ? "MMM yyyy" : "d MMM");
  const picker = (
    <EventCalendarDatePicker
      // In one row nothing on screen names the open view, so the title says it to a screen reader.
      aria-label={`${shortTitle}, ${title}${oneRow ? `, ${viewName(view)} view` : ""}, ${i18n.labels.goToDate.toLowerCase()}`}
      showToday
      weekStartsOn={0}
      className="h-9 w-auto min-w-0 shrink-0 gap-1 px-1 pointer-coarse:min-h-11"
    >
      <span className="text-[13px] font-semibold sm:hidden">{shortTitle}</span>
      <EventCalendarTitle render={<span />} className="hidden text-[15px] font-semibold sm:inline" />
      <ChevronDown aria-hidden className="size-3 shrink-0" />
    </EventCalendarDatePicker>
  );
  const t = useTranslations("Commerce.calendar");
  // Visible text from `sm` up; on a phone the spinner keeps it as a tooltip and for screen readers.
  const loading = layoutLoading ? (
    <span role="status" title={t("loadingLayout")} className="flex shrink-0 items-center gap-1.5 text-xs text-muted-foreground">
      <Spinner aria-hidden />
      <span className="max-sm:sr-only">{t("loadingLayout")}</span>
    </span>
  ) : null;
  const mobileView = <CalendarViewSelect disabled={layoutLoading} />;
  // Beats the calendar card's `[&_*]:border-border`, which would outline every flat button in here.
  const toolbar = "border-b border-border [&_button]:border-transparent [&_button]:text-[13px] [&_button]:shadow-none pointer-coarse:[&_button]:text-sm";
  if (oneRow) return (
    <div className={cn(toolbar, "flex flex-wrap items-center gap-x-0.5 px-1.5 py-1.5")} data-testid="calendar-toolbar">
      <TooltipProvider delay={400}>
        <EventCalendarNavPrev className="size-9 shrink-0 pointer-coarse:size-11" />
        {picker}
        <EventCalendarNavNext className="size-9 shrink-0 pointer-coarse:size-11" />
        <div className="ms-auto flex shrink-0 items-center gap-0.5">
          {layoutLoading ? <span role="status" className="sr-only">{t("loadingLayout")}</span> : null}
          {children}
          {primaryAction}
        </div>
      </TooltipProvider>
    </div>
  );
  return (
    <div className={toolbar} data-testid="calendar-toolbar">
      <TooltipProvider delay={400}>
        {/* The view switch and the primary action wrap together under the date navigation. */}
        <div className="hidden px-4 py-3 sm:block">
          <PaneHeader
            leading={
              <>
                <EventCalendarNavToday className="h-9 px-3 pointer-coarse:min-h-11" />
                <EventCalendarNavPrev className="size-9 pointer-coarse:size-11" />
                {picker}
                <EventCalendarNavNext className="size-9 pointer-coarse:size-11" />
              </>
            }
            actions={
              <>
                {loading}
                <CalendarViewSwitch disabled={layoutLoading} />
                {primaryAction}
              </>
            }
          />
        </div>
        <div className="flex flex-wrap items-center gap-0.5 px-2 pt-2 pb-1 sm:hidden">
          <EventCalendarNavPrev className="size-9 shrink-0 pointer-coarse:size-11" />
          {picker}
          <EventCalendarNavNext className="size-9 shrink-0 pointer-coarse:size-11" />
          <div className="ms-auto flex shrink-0 items-center gap-1">{bare ? mobileView : primaryAction}</div>
        </div>
        {bare ? null : <div className="flex min-w-0 flex-wrap items-center gap-x-0.5 gap-y-1 px-2 pb-1.5 sm:gap-2 sm:border-t sm:border-border sm:px-4 sm:py-2">
          {search}
          <div className="flex items-center gap-1 sm:hidden">{loading}{mobileView}</div>
          {children}
        </div>}
      </TooltipProvider>
    </div>
  );
}

function useViews() {
  const { view, dayCount, availableViews, setView } = useEventCalendarView();
  const { i18n } = useEventCalendarSettings();
  return { view, views: availableViews, setView, viewName: (option: typeof view) => option === "days" ? i18n.viewNames.days(dayCount) : i18n.viewNames[option] };
}

/** Day, Week and List side by side. */
export function CalendarViewSwitch({ disabled }: { disabled?: boolean }) {
  const { view, views, setView, viewName } = useViews();
  return (
    <ToggleGroup variant="segmented" tone="subtle" value={view} onValueChange={setView} aria-label="Calendar view" disabled={disabled} className="p-0.5">
      {views.map((option) => (
        <ToggleGroupItem key={option} value={option} className="h-9! pointer-coarse:h-11! data-[state=on]:bg-background! data-[state=on]:text-foreground!">
          {viewName(option)}
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  );
}

/** The same in one word, where there is no room for all of them. */
export function CalendarViewSelect({ disabled, icon, className }: { disabled?: boolean; /** Instead of the word. */ icon?: ReactNode; className?: string }) {
  const { view, views, setView, viewName } = useViews();
  return (
    <Select value={view} onValueChange={(next) => setView(next as typeof view)} disabled={disabled}>
      <SelectTrigger
        aria-label={icon ? `Calendar view: ${viewName(view)}` : "Calendar view"}
        className={cn("h-9 w-auto gap-1 border-0 bg-transparent px-2 text-sm font-semibold shadow-none pointer-coarse:min-h-11", className)}
      >
        {icon ?? <SelectValue>{viewName(view)}</SelectValue>}
      </SelectTrigger>
      <SelectContent>
        {views.map((option) => (
          <SelectItem key={option} value={option}>
            {viewName(option)}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

/** A live schedule filter stays visible; the booking lookup can collapse on a phone. */
export function AdminCalendarSearch({ label, placeholder, value, onChange, inline = false, open, onOpenChange, children }: {
  label: string;
  placeholder: string;
  value: string;
  onChange: (value: string) => void;
  inline?: boolean;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  children?: ReactNode;
}) {
  const phone = useIsMobile(640);
  const field = useRef<HTMLInputElement>(null);
  const content = <div className={inline ? "relative min-w-0 basis-full sm:flex-1 sm:max-w-60" : "relative min-w-0 flex-1 sm:max-w-60"}>
    <SearchIcon aria-hidden className="pointer-events-none absolute start-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
    <Input ref={field} type="search" aria-label={label} placeholder={placeholder} value={value} onChange={event => onChange(event.target.value)} className={inline ? "h-11 ps-9 pe-11 sm:h-9 pointer-coarse:min-h-11 [&::-webkit-search-cancel-button]:hidden" : "h-9 ps-9 pointer-coarse:min-h-11"} />
    {inline && value ? (
      <Button type="button" variant="ghost" size="icon" aria-label="Clear search" className="absolute inset-y-0 end-0 h-full w-11" onClick={() => {
        onChange("");
        field.current?.focus();
      }}>
        <X aria-hidden className="size-4" />
      </Button>
    ) : null}
    {children}
  </div>;
  return phone && !inline ? <Popover open={open} onOpenChange={onOpenChange}><PopoverTrigger asChild><Button size="icon" variant="ghost" aria-label={label}><SearchIcon aria-hidden className="size-4" /></Button></PopoverTrigger><PopoverContent align="start" className="w-[min(20rem,calc(100vw-2rem))]">{content}</PopoverContent></Popover> : content;
}
