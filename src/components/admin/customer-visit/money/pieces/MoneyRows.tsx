import { hasMoney } from "@/components/admin/customers/customer-transactions";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";
import { entryCells, entryDetail, entryStatus, entryTitle, entryWhen, type About, type Entry } from "../join";
import type { Paper } from "../model";

const TONES = {
  paid: "border-emerald-300 bg-emerald-50 text-emerald-900 dark:border-emerald-400/40 dark:bg-emerald-400/10 dark:text-emerald-200",
  part: "border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-400/40 dark:bg-amber-400/10 dark:text-amber-200",
  owed: "border-red-300 bg-red-50 text-red-900 dark:border-red-400/40 dark:bg-red-400/10 dark:text-red-200",
  quiet: "border-transparent bg-muted text-muted-foreground",
} as const;
/** Date, What, Amount, Status by the room the list has; narrower, What and Amount. */
const COLUMNS = "grid grid-cols-[minmax(0,1fr)_auto] items-start gap-x-3 px-3 @lg:grid-cols-[4.5rem_minmax(0,1fr)_auto_7.5rem]";

export const StatusBadge = ({ status }: { status: ReturnType<typeof entryStatus> }) => status
  ? <Badge data-testid="row-status" className={cn("whitespace-nowrap", TONES[status.tone])}>{status.text}</Badge> : null;

/** One row for one thing; the whole row opens what is in it. */
export default function MoneyRows({ entries, about, papers, onOpen }: {
  entries: readonly Entry[]; about: ReadonlyMap<string, About>; papers: ReadonlyMap<string, Paper[]>; onOpen: (entry: Entry) => void;
}) {
  return (
    <div className="@container min-w-0 overflow-hidden rounded-xl border border-border bg-card">
      <div aria-hidden className={cn(COLUMNS, "hidden border-b border-border py-2 text-xs font-medium text-muted-foreground @lg:grid")}>
        <span>Date</span><span>What</span><span className="text-right">Amount</span><span>Status</span>
      </div>
      <ul aria-label="Transactions list" className="grid divide-y divide-border">
        {entries.map((entry) => <Row key={entry.key} entry={entry} about={about} papers={papers} onOpen={onOpen} />)}
      </ul>
    </div>
  );
}

function Row({ entry, about, papers, onOpen }: { entry: Entry; about: ReadonlyMap<string, About>; papers: ReadonlyMap<string, Paper[]>; onOpen: (entry: Entry) => void }) {
  const cells = entryCells(entry), status = entryStatus(entry), when = entryWhen(entry), detail = entryDetail(entry, about, papers);
  const merged = entry.rows.find((row) => row.from)?.from;
  return (
    <li data-testid="money-row" data-kind={entry.head.kind}>
      <button type="button" onClick={() => onOpen(entry)} className={cn(COLUMNS, "min-h-14 w-full py-3 text-left hover:bg-muted/50 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring")}>
        <span className="hidden text-sm text-muted-foreground @lg:block">{when}</span>
        <span className="grid min-w-0 gap-0.5">
          <span className="font-medium [overflow-wrap:anywhere]">{entryTitle(entry, about)}</span>
          <span className="text-xs text-muted-foreground [overflow-wrap:anywhere]">{detail}<span className="@lg:hidden">{detail ? ", " : ""}{when}</span></span>
          {merged ? <span><Badge variant="muted">From merged profile {merged}</Badge></span> : null}
        </span>
        <span className="grid justify-items-end gap-1 text-right tabular-nums @lg:contents">
          <span className="grid justify-items-end text-right tabular-nums">
            {cells.amount ? <span data-testid="row-amount" className="font-medium">{cells.amount}</span> : null}
            {cells.paid ? <span data-testid="row-paid" className="text-xs text-muted-foreground">{cells.paid}</span> : null}
          </span>
          <span className="@lg:justify-self-start">{hasMoney(entry.head) ? <StatusBadge status={status} /> : null}</span>
        </span>
      </button>
    </li>
  );
}
