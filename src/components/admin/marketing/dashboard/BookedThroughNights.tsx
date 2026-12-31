import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import type { FunctionReturnType } from "convex/server";
import { pluralize, SkeletonRows } from "@/components/admin/admin-bulk";
import { throughText } from "@/components/admin/booked-through/booked-through";
import { formatMoney } from "@/shared/format";
import { useKeptQuery } from "@/shared/convex/kept-queries";

type Answer = FunctionReturnType<typeof api.marketing.report.bookedThrough>;
type Row = NonNullable<Answer>["rows"][number];

/** Nights and money by "Booked through", for the stays that arrive in the dates of the report. */
export function BookedThroughNights({ from, to, property }: { from: string; to: string; property: Id<"properties"> | null }) {
  return <BookedThroughNightsView answer={useKeptQuery(api.marketing.report.bookedThrough, { from, to, ...(property ? { propertyId: property } : {}) })} />;
}

/** Most nights first; "Not noted" says how much isn't known, so it comes last. */
const inOrder = (rows: readonly Row[]) => [...rows].sort((a, b) => Number(a.through === null) - Number(b.through === null) || b.nights - a.nights || b.received - a.received || throughText(a.through, a.agent).localeCompare(throughText(b.through, b.agent)));

export function BookedThroughNightsView({ answer }: { answer: Answer | undefined }) {
  const rows = inOrder(answer?.rows ?? []), sum = (key: "stays" | "nights" | "received") => rows.reduce((total, row) => total + row[key], 0);
  const number = "py-2 ps-3 text-right tabular-nums";
  return (
    <section aria-labelledby="booked-through" className="grid min-w-0 gap-2">
      <div>
        <h2 id="booked-through" className="text-base font-semibold">Booked through</h2>
        <p className="text-sm text-muted-foreground">Stays that arrive in these dates. What a site took from its own guest isn’t here.</p>
      </div>
      {answer === undefined ? <SkeletonRows label="Loading Booked through" rows={3} />
        : answer === null ? <p className="text-sm text-muted-foreground">Too many stays for one table. Choose fewer days.</p>
        : !rows.length ? <p className="text-sm text-muted-foreground">No stays arrive in these dates.</p> : (
          <table className="w-full max-w-2xl font-sans text-sm">
            <thead className="text-xs text-muted-foreground">
              <tr className="border-b border-border">
                <th scope="col" className="py-2 text-left font-medium">Booked through</th>
                <th scope="col" className="py-2 ps-3 text-right font-medium">Stays</th>
                <th scope="col" className="py-2 ps-3 text-right font-medium">Nights</th>
                <th scope="col" className="py-2 ps-3 text-right font-medium">Received</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {rows.map((row) => (
                <tr key={`${row.through} ${row.agent ?? ""}`}>
                  <th scope="row" className="py-2 text-left font-normal wrap-anywhere">{throughText(row.through, row.agent)}</th>
                  <td className={number}>{row.stays}</td>
                  <td className={number}>{row.nights}</td>
                  <td className={number}>{row.received ? formatMoney(row.received) : <span className="text-muted-foreground">—</span>}</td>
                </tr>
              ))}
            </tbody>
            <tfoot className="border-t border-border font-semibold">
              <tr><th scope="row" className="py-2 text-left">All</th><td className={number}>{sum("stays")}</td><td className={number}>{sum("nights")}</td><td className={number}>{formatMoney(sum("received"))}</td></tr>
            </tfoot>
          </table>
        )}
      {answer?.otherMoney ? <p className="text-xs text-muted-foreground">{pluralize(answer.otherMoney, "stay")} paid in another currency: the money isn’t added up.</p> : null}
    </section>
  );
}
