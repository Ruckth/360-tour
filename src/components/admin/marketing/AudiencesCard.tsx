"use client";

import { useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import type { FunctionReturnType } from "convex/server";
import { CHANNEL_LABELS, CONSENT_CHANNELS } from "convex/shared/customerConsent";
import { useId } from "react";
import { SkeletonRows } from "@/components/admin/admin-bulk";
import { formatStamp } from "./marketing-format";

type Audiences = NonNullable<FunctionReturnType<typeof api.pos.customerOutreach.audiences>>;
type Audience = Audiences["audiences"][number]["audience"];

export const AUDIENCE_LABELS: Record<Audience, string> = {
  review_request: "Review request (stay ended in the last 14 days)",
  return_offer: "Return offer (lapsed guests)",
  birthday: "Birthdays in the next 14 days",
  anniversary: "Anniversaries in the next 14 days",
  expiring: "Packages or vouchers ending within 14 days",
};

/**
 * Count-only audiences: how many guests in each outreach audience agreed to marketing on each
 * channel, from last night's run. Never names, contacts or ids. Staff contact guests from To chase.
 */
export function AudiencesCard() {
  const data = useQuery(api.pos.customerOutreach.audiences, {});
  return <AudiencesView data={data} />;
}

export function AudiencesView({ data }: { data: Audiences | null | undefined }) {
  const headingId = useId();
  return (
    <section aria-labelledby={headingId} className="grid min-w-0 gap-3 rounded-xl border border-border bg-card p-4 sm:p-6">
      <div className="grid gap-1">
        <h2 id={headingId} className="text-lg font-semibold">Audiences</h2>
        <p className="text-sm text-muted-foreground">Guests who agreed to marketing on each channel. Counts only; staff contact guests from Customers › To chase. Nothing is sent automatically.</p>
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
                    <td className="px-2 py-2 text-right font-semibold tabular-nums">{row.any}</td>
                    {row.channels.map((cell) => <td key={cell.channel} className="px-2 py-2 text-right tabular-nums">{cell.count}</td>)}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="text-xs text-muted-foreground">
            As of {formatStamp(data.computedAt)}. A guest counts once per channel they agreed to.{data.partial ? " The run stopped early, so some counts may be low." : ""}
          </p>
        </>}
    </section>
  );
}
