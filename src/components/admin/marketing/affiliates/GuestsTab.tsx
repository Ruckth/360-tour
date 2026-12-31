import { api } from "convex/_generated/api";
import { useQuery } from "convex/react";
import { useState } from "react";
import { StatusBadge } from "@/components/admin/StatusBadge";
import { customerPath } from "@/components/admin/customers/customer-ui";
import { PaneHeader } from "@/components/ui/layout/pane-header";
import { Row } from "@/components/ui/layout/row";
import { SegmentedTabs } from "@/components/ui/segmented-tabs";
import { StatStrip } from "@/components/ui/stat";
import Link from "@/platform/link";
import { formatMoney } from "@/shared/format";
import { ProgrammeOff } from "./ProgrammeOff";

type Period = "month" | "quarter" | "year";
const PERIODS: { value: Period; label: string }[] = [
  { value: "month", label: "30 days" },
  { value: "quarter", label: "90 days" },
  { value: "year", label: "12 months" },
];
const WHO = { stayed: "guests with a completed stay", members: "members", tier: "guests at" } as const;
const money = (satang: number) => formatMoney(satang, "THB", { locale: "en" });
const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const SETTINGS_HREF = "/admin/marketing/affiliates?tab=settings#guest-invites";

/**
 * Affiliates › Guests. The guest invite programme over a period: links opened (all
 * time), friends who booked, credit given, invite codes refused at checkout, the top inviters (their
 * profile one tap away) and every invite code with its status.
 */
export function GuestsTab() {
  const [period, setPeriod] = useState<Period>("month");
  const summary = useQuery(api.marketing.invites.programmeSummary, { period });
  return (
    <div className="mx-auto grid w-full min-w-0 max-w-7xl gap-5 px-4 py-4 sm:px-6" data-testid="guests-tab">
      <SegmentedTabs label="Period" value={period} onValueChange={setPeriod} tabs={PERIODS} />
      {summary === undefined ? <p className="text-sm text-muted-foreground">Loading…</p> : !summary.enabled ? (
        <ProgrammeOff title="Guest invites are off" what="Once on, returning guests can invite friends." settings="GUEST_INVITES_ENABLED, AFFILIATE_PROGRAMME_ENABLED" />
      ) : (
        <>
          <p className="text-sm text-muted-foreground" data-testid="guests-status">
            {summary.status.on
              ? `Invites are on for ${summary.status.who === "tier" ? `${WHO.tier} ${summary.status.tier[0].toUpperCase()}${summary.status.tier.slice(1)} or higher` : WHO[summary.status.who]}.`
              : "Invites are paused."}{" "}
            <Link href={SETTINGS_HREF} className="font-medium text-primary underline-offset-4 hover:underline">Settings › Guest invites</Link>
          </p>
          <StatStrip items={[
            { label: "Shared", value: String(summary.opened), hint: "Link opens, all time", info: "Human opens of guests' invite links. Bots are not counted." },
            { label: "Booked", value: String(summary.booked), hint: `${summary.newGuests} new ${summary.newGuests === 1 ? "guest" : "guests"}` },
            { label: "Credit given", value: money(summary.creditGiven) },
          ]} />
          <p className="text-sm" data-testid="guests-blocked">
            <b>Blocked automatically: {summary.blocked.total}</b>
            {summary.blocked.total ? (
              <span className="text-muted-foreground">
                {" · "}{[
                  summary.blocked.own_invite ? count(summary.blocked.own_invite, "own code") : "",
                  summary.blocked.not_new_guest ? count(summary.blocked.not_new_guest, "not a new guest", "not new guests") : "",
                  summary.blocked.invite_used ? count(summary.blocked.invite_used, "invite already used", "invites already used") : "",
                ].filter(Boolean).join(" · ")}
              </span>
            ) : null}
          </p>
          {summary.partial ? <p className="text-xs text-muted-foreground">Counts cover the newest 200 invite codes.</p> : null}
          <section className="grid gap-2">
            <PaneHeader title="Top inviters" description="Friends shown by first name or initial only." />
            {summary.top.length ? (
              <ul className="divide-y divide-border rounded-lg border border-border" aria-label="Top inviters">
                {summary.top.map((row) => (
                  <Row
                    key={row.customerId}
                    href={customerPath(row.customerId)}
                    title={row.name}
                    subtitle={count(row.friends, "friend")}
                    meta={money(row.credit)}
                  />
                ))}
              </ul>
            ) : <p className="text-sm text-muted-foreground">No friends have booked in this period.</p>}
          </section>
          <InviteCodes />
        </>
      )}
    </div>
  );
}

const STATUS_TONE = { active: "success", paused: "warning", blocked: "danger" } as const;

/** Every invite code, newest first: who it belongs to (where the role may see names), opens and status; each opens the guest's profile. */
function InviteCodes() {
  const inviters = useQuery(api.marketing.invites.listInviters, {});
  if (!inviters?.rows.length) return null;
  return (
    <section className="grid gap-2">
      <PaneHeader title="Invite codes" description="Pause or block a code from the guest's profile." />
      <ul className="divide-y divide-border rounded-lg border border-border" aria-label="Invite codes">
        {inviters.rows.map((row) => (
          <Row
            key={row._id}
            href={customerPath(row.customerId)}
            title={<span className="font-mono">{row.code}</span>}
            subtitle={<span className="[overflow-wrap:anywhere]">{row.statusReason ? `${row.label} · ${row.statusReason}` : row.label}</span>}
            meta={
              <span className="inline-flex items-center gap-2">
                <span className="text-xs tabular-nums text-muted-foreground">{count(row.opens, "open")}</span>
                <StatusBadge tone={STATUS_TONE[row.status]} label={row.status[0].toUpperCase() + row.status.slice(1)} />
              </span>
            }
          />
        ))}
      </ul>
      {inviters.more ? <p className="text-xs text-muted-foreground">Showing the newest 100 codes.</p> : null}
    </section>
  );
}
