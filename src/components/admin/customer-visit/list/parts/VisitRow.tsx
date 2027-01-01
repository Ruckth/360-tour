import type { ReactNode } from "react";
import { StatusBadge } from "@/components/admin/StatusBadge";
import { cn } from "@/lib/utils";
import { staffTime } from "@/shared/format/dates";
import RowLink from "./RowLink";
import type { Row } from "./rows";

/** One visit of today: who, when, what, how far it is and whose turn. */
export default function VisitRow({ row, current, onOpen, link }: {
  row: Row;
  /** The visit open beside the list. */
  current: boolean;
  onOpen: () => void;
  /** "Link customer", on a visit without one, for people who may link. */
  link?: ReactNode;
}) {
  const done = row.stepsCount ? Math.round((row.stepsDone / row.stepsCount) * 100) : 0;
  return (
    <li className={cn("border-t border-border first:border-t-0", row.yours && "border-l-4 border-l-primary", current && "bg-muted ring-2 ring-inset ring-foreground/40")}>
      <RowLink row={row} onClick={onOpen} aria-current={current ? "page" : undefined}
        className="grid min-h-16 grid-cols-[3rem_minmax(0,1fr)] gap-x-3 px-4 py-2 hover:bg-muted sm:px-3 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring">
        <span className="pt-0.5 text-sm font-medium tabular-nums">{row.start === null ? "Stay" : staffTime(row.start)}</span>
        <span className="grid min-w-0 gap-1">
          <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span className="min-w-0 font-semibold [overflow-wrap:anywhere]">{row.name}</span>
            {row.unconfirmed ? <StatusBadge tone="warning" label="Online booking, not paid yet" className="whitespace-normal" /> : null}
            {row.yours ? <StatusBadge tone="info" label="Yours" /> : null}
            {row.warnings ? <StatusBadge tone="danger" label={row.warnings === 1 ? "1 warning" : `${row.warnings} warnings`} /> : null}
            {row.toPay ? <StatusBadge tone="warning" label="To pay" /> : null}
          </span>
          <span className="text-sm text-muted-foreground [overflow-wrap:anywhere]">{[row.what, row.withName && `with ${row.withName}`, row.place].filter(Boolean).join(" · ")}</span>
          {row.stepsCount ? (
            <span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
              <span aria-hidden className="h-1.5 w-16 shrink-0 overflow-hidden rounded-full bg-border"><span className="block h-full bg-primary" style={{ width: `${done}%` }} /></span>
              <span className={cn("min-w-0 flex-1 basis-20", row.myTurn && "font-semibold text-foreground")}>
                {row.step ? `${row.myTurn ? "Your turn: " : ""}${row.step.label}` : "All steps done"}
                <span className="sr-only">, {row.stepsDone} of {row.stepsCount} steps done</span>
              </span>
            </span>
          ) : null}
        </span>
      </RowLink>
      {link ? <div className="px-3 pb-2 pl-[min(4.75rem,20vw)] sm:pl-[min(4.5rem,20vw)]">{link}</div> : null}
    </li>
  );
}
