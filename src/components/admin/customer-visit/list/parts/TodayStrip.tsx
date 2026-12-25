import { useLayoutEffect, useRef, type ComponentType } from "react";
import { cn } from "@/lib/utils";
import Link from "@/platform/link";
import { staffTime } from "@/shared/format/dates";
import { rowHref } from "./rows";
import { useTodayRows } from "./use-today";

const CHIP = "flex min-h-11 shrink-0 items-center gap-1.5 rounded-xl border px-3 text-sm whitespace-nowrap focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring";

/** Phone and tablet: today's customers in a row on top, so the next one is one tap. It scrolls inside itself. */
const TodayStrip: ComponentType<{ current?: string }> = ({ current }) => {
  const { day } = useTodayRows();
  const strip = useRef<HTMLDivElement>(null);
  const room = useRef<HTMLSpanElement>(null);
  const rows = day ? [...day.rows].sort((a, b) => (a.start ?? Number.MAX_SAFE_INTEGER) - (b.start ?? Number.MAX_SAFE_INTEGER) || a.name.localeCompare(b.name)) : [];
  const loaded = !!day;
  // The open one is in sight, about the middle, and the row starts at the start of a name, never in one: past the
  // last name there is room for that. Only the row moves, never the page.
  useLayoutEffect(() => {
    const row = strip.current, open = row?.querySelector<HTMLElement>('[aria-current="page"]');
    if (!row || !open || !room.current) return;
    const middle = open.offsetLeft - (row.clientWidth - open.offsetWidth) / 2;
    const chips = [...row.querySelectorAll("a")].filter((chip) => open.offsetLeft + open.offsetWidth <= chip.offsetLeft + row.clientWidth);
    const first = chips.findLast((chip) => chip.offsetLeft <= middle) ?? chips[0] ?? open;
    room.current.style.width = "0px";
    room.current.style.width = `${Math.max(0, first.offsetLeft + row.clientWidth - row.scrollWidth)}px`;
    row.scrollLeft = first.offsetLeft;
  }, [current, loaded]);
  return (
    <nav aria-label="Today’s visits" className="flex min-w-0 gap-2 border-b border-border px-3 py-2">
      <Link href="/admin/customers?scope=today" className={cn(CHIP, "border-border bg-card font-semibold hover:bg-muted")}>Today</Link>
      <div ref={strip} className="relative flex min-w-0 flex-1 gap-2 overflow-x-auto [scrollbar-width:none]">
        {rows.map((row) => (
          <Link key={row.visit} href={rowHref(row)} aria-current={row.visit === current ? "page" : undefined}
            className={cn(CHIP, "border-transparent hover:bg-muted aria-[current=page]:border-border aria-[current=page]:bg-card aria-[current=page]:shadow-sm")}>
            <span className="text-xs text-muted-foreground tabular-nums">{row.start === null ? "Stay" : staffTime(row.start)}</span>
            <span className="font-semibold">{row.name.split(" ")[0]}</span>
          </Link>
        ))}
        <span ref={room} aria-hidden className="-ml-2 shrink-0" />
      </div>
    </nav>
  );
};
export default TodayStrip;
