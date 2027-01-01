import { Check } from "lucide-react";
import { cn } from "@/lib/utils";
import { formatDate, formatMoney } from "@/shared/format";
import { slugPath, type SaleLine, type Touch } from "./report-model";

/** One sale and the two links it can be credited to. Never a guest's name. */
type Story = { ref: string; first: string; last: string; amount: number; day?: string };

const EXAMPLE: Story = { ref: "A stay", first: "/ig", last: "/f1", amount: 850_000 };

/** A sale of this report whose first and last link differ (a stay before the others); undefined when there is none. */
function pickStory(lines: readonly SaleLine[]): Story | undefined {
  const fitting = lines.filter(({ sale, group, collected, refunded }) =>
    group === "tracked" && sale.first && sale.last && sale.first.linkId !== sale.last.linkId && collected - refunded > 0);
  const line = fitting.find(({ sale }) => sale.kind === "stay") ?? fitting[0];
  if (!line?.sale.first || !line.sale.last) return undefined;
  const { sale } = line;
  return {
    ref: sale.ref ?? "One sale",
    first: slugPath(line.sale.first.slug),
    last: slugPath(line.sale.last.slug),
    // As the dashboard counts it: in the Finance view only the money of these dates.
    amount: line.collected - line.refunded,
    day: sale.createdDay,
  };
}

/** How a sale is credited (91): the links in the order they were opened, the booking, and the money at the one that counts. */
export function AttributionTimeline({ touch, lines }: { touch: Touch; lines: readonly SaleLine[] }) {
  const real = pickStory(lines);
  const story = real ?? EXAMPLE;
  const amount = formatMoney(story.amount);
  const station = (which: Touch, slug: string) => {
    const on = touch === which;
    return (
      <div className={cn("grid min-w-0 content-start gap-1", which === "last" && "justify-items-center text-center")}>
        <span aria-hidden className={cn("size-3 rounded-full border-2", on ? "border-primary bg-primary" : "border-muted-foreground bg-popover")} />
        <span className={cn("max-w-full font-mono [overflow-wrap:anywhere]", on ? "font-semibold text-foreground" : "text-muted-foreground")}>{slug}</span>
        <span className="text-muted-foreground">{which === "first" ? "First link" : "Last link"}</span>
      </div>
    );
  };
  return (
    <div data-slot="attribution-timeline" className="grid gap-3 text-xs">
      <p className="flex flex-wrap items-center justify-between gap-2 font-medium text-foreground">
        {story.ref}
        {real ? null : <span className="rounded-full bg-muted px-2 py-0.5 text-muted-foreground">Example</span>}
      </p>
      <p className="sr-only">
        {story.ref}, {amount}: credited to {touch === "first" ? story.first : story.last}, the {touch} link opened, not to {touch === "first" ? story.last : story.first}.
      </p>
      <div aria-hidden className="grid gap-1.5">
        <div className="relative h-6">
          <span
            data-slot="money-chip"
            style={touch === "first" ? { left: "0%", transform: "none" } : { left: "50%", transform: "translateX(-50%)" }}
            className="absolute top-0 inline-flex items-center gap-1 whitespace-nowrap rounded-full bg-primary px-2 py-0.5 font-semibold tabular-nums text-primary-foreground transition-all duration-300 ease-out motion-reduce:transition-none"
          >
            <Check className="size-3 shrink-0" />
            {amount}
          </span>
        </div>
        <div className="relative grid grid-cols-3 gap-2">
          <span className="absolute inset-x-1 top-[0.3125rem] h-0.5 bg-border" />
          <div className="contents [&>*]:relative">
            {station("first", story.first)}
            {station("last", story.last)}
            <div className="grid min-w-0 content-start justify-items-end gap-1 text-right">
              <span className="size-3 rounded-sm bg-foreground" />
              <span className="font-medium text-foreground">Booked</span>
              {story.day ? <span className="text-muted-foreground">{formatDate(story.day)}</span> : null}
            </div>
          </div>
        </div>
      </div>
      <p className="leading-5 text-muted-foreground">
        Links opened in the 30 days before booking count. Both choices split the same sales, so never add them together.
      </p>
    </div>
  );
}
