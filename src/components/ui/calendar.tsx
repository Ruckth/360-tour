import { ChevronDown, ChevronLeft, ChevronRight } from "lucide-react";
import {
  DayPicker,
  getDefaultClassNames,
  type DayPickerProps,
} from "react-day-picker";
import { cn } from "@/lib/utils";

export function Calendar({
  className,
  classNames,
  showOutsideDays = true,
  appearance = "default",
  compact = false,
  ...props
}: DayPickerProps & { appearance?: "default" | "booking"; compact?: boolean }) {
  const defaultClassNames = getDefaultClassNames();
  // A caption with a month or year list (opt-in) needs taller, tappable controls; the plain caption is unchanged.
  const dropdown = props.captionLayout?.startsWith("dropdown") ?? false;

  return (
    <DayPicker
      showOutsideDays={showOutsideDays}
      className={cn("p-0", className)}
      classNames={{
        root: cn(defaultClassNames.root, "relative"),
        months: "flex flex-col gap-4",
        month: "relative space-y-4",
        month_caption: cn(
          "pointer-events-none flex h-9 items-center justify-center px-10",
          dropdown && "pointer-coarse:h-11 pointer-coarse:px-12",
        ),
        caption_label: cn(
          "text-sm font-semibold text-foreground",
          dropdown && "inline-flex items-center gap-1",
        ),
        dropdowns: "flex items-center gap-2 text-sm font-semibold text-foreground",
        dropdown_root:
          "pointer-events-auto relative inline-flex h-9 pointer-coarse:h-11 items-center rounded-md px-2 ring-1 ring-inset ring-border has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring",
        // The real list lies over its label; 16px text keeps iOS from zooming the page.
        dropdown: "absolute inset-0 w-full cursor-pointer text-base opacity-0",
        nav: "pointer-events-none absolute inset-x-0 top-0 z-10 flex items-center justify-between",
        button_previous:
          "pointer-events-auto inline-flex h-8 w-8 pointer-coarse:size-11 items-center justify-center rounded-full bg-transparent p-0 text-foreground transition hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-35",
        button_next:
          "pointer-events-auto inline-flex h-8 w-8 pointer-coarse:size-11 items-center justify-center rounded-full bg-transparent p-0 text-foreground transition hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-35",
        month_grid: "w-full border-collapse space-y-1",
        weekdays: "grid grid-cols-7",
        weekday:
          "flex h-9 items-center justify-center rounded-md text-[0.8rem] font-medium text-muted-foreground",
        week: "mt-2 grid grid-cols-7",
        day: "relative flex h-9 pointer-coarse:h-11 w-full items-center justify-center p-0 text-center text-sm",
        day_button:
          "inline-flex h-9 w-9 pointer-coarse:size-11 items-center justify-center rounded-md border border-transparent bg-transparent p-0 text-sm font-normal transition hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring aria-selected:opacity-100 disabled:pointer-events-none disabled:opacity-45",
        selected:
          props.mode === "single"
            ? "rounded-md bg-primary text-primary-foreground [&>button]:bg-primary [&>button]:text-primary-foreground hover:[&>button]:bg-primary"
            : "text-foreground",
        today:
          "rounded-md border border-gold bg-transparent font-semibold text-foreground data-[selected]:border-transparent",
        outside: "text-muted-foreground opacity-45",
        disabled: "text-muted-foreground opacity-30",
        hidden: "invisible",
        range_start:
          "rounded-l-md bg-primary text-primary-foreground [&>button]:bg-primary [&>button]:text-primary-foreground hover:[&>button]:bg-primary hover:[&>button]:text-primary-foreground",
        range_end:
          "rounded-r-md bg-primary text-primary-foreground [&>button]:bg-primary [&>button]:text-primary-foreground hover:[&>button]:bg-primary hover:[&>button]:text-primary-foreground",
        range_middle:
          "rounded-none bg-gold-light/45 text-foreground [&>button]:rounded-none [&>button]:bg-transparent [&>button]:text-foreground hover:[&>button]:bg-transparent",
        ...(appearance === "booking" ? bookingCalendarClassNames(compact) : {}),
        ...classNames,
      }}
      components={{
        Chevron: ({ orientation }) =>
          orientation === "down" ? (
            <ChevronDown aria-hidden className="h-4 w-4" />
          ) : orientation === "left" ? (
            <ChevronLeft className="h-4 w-4" />
          ) : (
            <ChevronRight className="h-4 w-4" />
          ),
      }}
      {...props}
    />
  );
}

function bookingCalendarClassNames(compact: boolean) {
  return {
    month_caption:
      "pointer-events-none flex h-8 items-center justify-start px-0 pr-16",
    caption_label: cn(
      "font-semibold text-foreground",
      compact ? "text-base" : "text-lg",
    ),
    nav: "pointer-events-none absolute right-0 top-0 z-10 flex items-center gap-1",
    button_previous:
      "pointer-events-auto inline-flex h-8 w-8 pointer-coarse:size-11 items-center justify-center rounded-full bg-transparent p-0 text-muted-foreground transition hover:bg-muted focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-ring/50 disabled:pointer-events-none disabled:opacity-30",
    button_next:
      "pointer-events-auto inline-flex h-8 w-8 pointer-coarse:size-11 items-center justify-center rounded-full bg-transparent p-0 text-foreground transition hover:bg-muted focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-ring/50 disabled:pointer-events-none disabled:opacity-30",
    weekday:
      "flex h-8 items-center justify-center rounded-md text-sm font-medium text-foreground",
    week: "mt-1 grid grid-cols-7",
    day: "relative flex h-9 pointer-coarse:h-11 w-full items-center justify-center p-0 text-center text-base",
    day_button:
      "inline-flex h-8 w-8 pointer-coarse:size-11 items-center justify-center rounded-full border border-transparent bg-transparent p-0 text-base font-medium transition hover:bg-muted focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-ring/50 aria-selected:opacity-100 disabled:pointer-events-none disabled:opacity-40",
    outside: "text-muted-foreground opacity-45",
    disabled: "text-muted-foreground opacity-30",
    today: "font-semibold text-foreground",
    range_start:
      "rounded-l-full bg-gold text-navy [&>button]:bg-gold [&>button]:text-navy hover:[&>button]:bg-gold",
    range_end:
      "rounded-r-full bg-gold text-navy [&>button]:bg-gold [&>button]:text-navy hover:[&>button]:bg-gold",
    range_middle:
      "rounded-none bg-gold/70 text-navy [&>button]:rounded-none [&>button]:bg-transparent [&>button]:text-navy hover:[&>button]:bg-transparent",
  };
}
