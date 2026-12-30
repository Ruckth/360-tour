import { api } from "convex/_generated/api";
import type { FunctionReturnType } from "convex/server";
import { CHANNEL_LABELS, CONSENT_CHANNELS } from "convex/shared/customerConsent";
import { useId } from "react";
import { canOpenCustomers } from "@/components/admin/admin-access";
import { SkeletonRows } from "@/components/admin/admin-bulk";
import { chasePath } from "@/components/admin/customers/customer-chase";
import { useStaffAccess } from "@/components/admin/staff-access";
import Link from "@/platform/link";
import { staffDateTime } from "@/shared/format/dates";
import { useKeptQuery } from "@/shared/convex/kept-queries";

type Audiences = NonNullable<FunctionReturnType<typeof api.pos.customerOutreach.audiences>>;
type Audience = Audiences["audiences"][number]["audience"];
type Cell = Audiences["audiences"][number]["any"];

/** "12", "Fewer than 5", or "Hidden" (a total that could reveal a small count). */
const cellText = (cell: Cell) => (cell.kind === "count" ? String(cell.value) : cell.kind === "fewer" ? "Fewer than 5" : "Hidden");

const AUDIENCE_LABELS: Record<Audience, string> = {
  review_request: "Review request (stay ended in the last 14 days)",
  return_offer: "Return offer (lapsed in the last 30 days)",
  birthday: "Birthdays in the next 14 days",
  anniversary: "Anniversaries in the next 14 days",
  expiring: "Packages or vouchers ending within 14 days",
};

/**
 * Count-only audiences: how many guests in each outreach audience agreed to marketing on each
 * channel, from last night's run. Never names, contacts or ids. Staff contact guests from To chase.
 */
export function AudiencesCard() {
  const data = useKeptQuery(api.pos.customerOutreach.audiences, {});
  return <AudiencesView data={data} />;
}

export function AudiencesView({ data }: { data: Audiences | null | undefined }) {
  const headingId = useId();
  // To chase is a Customers page: the link only for those who can open it.
  const chase = canOpenCustomers(useStaffAccess());
  return (
    <section aria-labelledby={headingId} className="grid min-w-0 gap-3 rounded-xl border border-border bg-card p-4 sm:p-6">
      <div className="grid gap-1">
        <h2 id={headingId} className="text-lg font-semibold">Audiences</h2>
        <p className="text-sm text-muted-foreground">
          Guests who agreed to marketing on each channel. Counts only; contact them from{" "}
          {chase ? <Link href={chasePath("outreach")} className="font-medium text-foreground underline underline-offset-2 pointer-coarse:inline-flex pointer-coarse:min-h-11 pointer-coarse:items-center">Customers › To chase</Link> : "Customers › To chase"}. Nothing is sent automatically.
        </p>
      </div>
      {data === undefined ? <SkeletonRows label="Loading audiences" rows={3} />
        : data === null ? <p className="text-sm text-muted-foreground">Counts appear after the first nightly run.</p>
        : <>
          <div className="min-w-0 overflow-x-auto">
            <table className="w-full min-w-[36rem] text-sm">
              <caption className="sr-only">Guests per audience and channel</caption>
              <thead className="text-left text-xs text-muted-foreground">
                <tr>
                  <th scope="col" className="py-2 pr-3 font-medium">Audience</th>
                  <th scope="col" className="px-2 py-2 text-right font-medium">Any channel</th>
                  {CONSENT_CHANNELS.map((channel) => <th key={channel} scope="col" className="px-2 py-2 text-right font-medium">{CHANNEL_LABELS[channel]}</th>)}
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {data.audiences.map((row) => (
                  <tr key={row.audience}>
                    <th scope="row" className="py-2 pr-3 text-left font-normal">{AUDIENCE_LABELS[row.audience]}</th>
                    <td className="px-2 py-2 text-right font-semibold tabular-nums">{cellText(row.any)}</td>
                    {row.channels.map((cell) => <td key={cell.channel} className="px-2 py-2 text-right tabular-nums">{cellText(cell.count)}</td>)}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="text-xs text-muted-foreground">
            As of {staffDateTime(data.computedAt)}. A guest counts once per channel they agreed to. Counts under 5 are hidden, and so is a row&apos;s total when any of its counts is.{data.partial ? " The run stopped early, so some counts may be low." : ""}
          </p>
        </>}
    </section>
  );
}
