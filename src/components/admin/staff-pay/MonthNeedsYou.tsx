import { useMutation, useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import { firstNameOf } from "convex/shared/staffPay/rules";
import { AlertTriangle, UserRound } from "lucide-react";
import { useState, type ReactElement } from "react";
import { adminStaffProfilePath } from "@/components/admin/admin-routes";
import { StaffAvatar } from "@/components/admin/StaffAvatar";
import { healthNotes } from "@/components/admin/report-health";
import { StaffTag } from "@/components/admin/StaffTag";
import { receiptPath } from "@/components/checkout/checkout-source";
import { newAttemptKey } from "@/components/checkout/pay-desk";
import { SellerSheet } from "@/components/checkout/SellerSheet";
import { Button } from "@/components/ui/button";
import { Row } from "@/components/ui/layout/row";
import type { useToast } from "@/components/ui/toast";
import Link from "@/platform/link";
import { errorText } from "@/shared/format/errors";
import { firstNames, monthName, type MonthAlerts, type MonthReport } from "./month-view";
import { PayRequests } from "./PayRequests";
import { baht } from "./staff-pay-copy";

type Notify = ReturnType<typeof useToast>["show"];
type Missing = MonthAlerts["missingSeller"][number];

const bill = (line: Missing) => (line.receiptNumber !== undefined ? `#${line.receiptNumber}` : "Bill");
/** What the seller is chosen for: "#1042 · Lemongrass oil", or every item it will be saved on. */
const sold = (lines: Missing[]) => `${lines.length > 1 ? `${lines.length} items: ` : ""}${lines.map((line) => `${bill(line)} · ${line.name}`).join(", ")}`;

/**
 * Needs you, for this month and an open past month: approvals first (PayRequests), then paid lines with no seller
 * or therapist, people in "No commission" who sold, people under their guaranteed minimum, and challenges whose
 * results are incomplete.
 */
export function MonthNeedsYou({ report, alerts, notify }: { report: MonthReport; alerts: MonthAlerts | undefined; notify: Notify }) {
  const [open, setOpen] = useState<string | null>(null);
  // One idempotency key per opened fix, so a retried save is the same correction.
  const [fixing, setFixing] = useState<{ lines: Missing[]; key: string } | null>(null);
  const catalog = useQuery(api.pos.catalog.stableCatalog, fixing ? {} : "skip");
  const change = useMutation(api.pos.commands.changePaidSeller.changePaidSeller);
  const changeAll = useMutation(api.pos.commands.changePaidSeller.changePaidSellers);
  const label = monthName(report.month, report.currentMonth);
  const soFar = report.month === report.currentMonth ? " so far" : "";
  const toggle = (row: string) => setOpen((now) => (now === row ? null : row));

  const rows: ReactElement[] = [];
  const sellers = alerts?.missingSeller ?? [];
  if (sellers.length) {
    rows.push(
      <Row
        key="seller"
        tone="warning"
        open={open === "seller"}
        onClick={() => toggle("seller")}
        leading={<AlertTriangle aria-hidden className="size-4 text-amber-700 dark:text-amber-300" />}
        title={`${sellers.length}${alerts?.moreSellers ? "+" : ""} paid ${sellers.length === 1 ? "line has" : "lines have"} no seller`}
        subtitle="No one earns commission on these until a seller is set"
        detail={
          <ul className="grid gap-1.5 py-3">
            {sellers.map((line) => (
              <li key={line.lineId} className="flex flex-wrap items-center gap-2 text-sm">
                <span className="min-w-0 flex-1">
                  <Link href={receiptPath(line.orderId)} className="font-medium text-primary underline-offset-2 hover:underline">{bill(line)}</Link>
                  {" · "}{line.name} · {baht(line.amount)}
                </span>
                <StaffTag
                  staff={null}
                  chevron
                  placeholder="Choose seller"
                  aria-label={`Choose who sold ${line.name} on ${bill(line)}`}
                  onClick={() => setFixing({ lines: [line], key: newAttemptKey() })}
                />
              </li>
            ))}
            {alerts?.moreSellers ? <li className="text-xs text-muted-foreground">And more. They show here as you set these.</li> : null}
            {sellers.length > 1 ? (
              <li><Button size="sm" variant="ghost" className="-ms-3" onClick={() => setFixing({ lines: sellers, key: newAttemptKey() })}>Same seller for all of these</Button></li>
            ) : null}
            <li className="text-xs text-muted-foreground">Counted in the bill’s month, with the rate that applied on the bill’s date. If that month is closed, in this month.</li>
          </ul>
        }
      />,
    );
  }
  const therapists = alerts?.missingTherapist ?? [];
  if (therapists.length) {
    rows.push(
      <Row
        key="therapist"
        tone="warning"
        open={open === "therapist"}
        onClick={() => toggle("therapist")}
        leading={<AlertTriangle aria-hidden className="size-4 text-amber-700 dark:text-amber-300" />}
        title={`${therapists.length}${alerts?.moreTherapists ? "+" : ""} paid walk-in ${therapists.length === 1 ? "service has" : "services have"} no therapist`}
        subtitle="Set the therapist on the receipt so they earn commission"
        detail={
          <ul className="grid gap-1.5 py-3">
            {therapists.map((line) => (
              <li key={line.lineId} className="text-sm">
                <Link href={receiptPath(line.orderId)} className="font-medium text-primary underline-offset-2 hover:underline">{bill(line)}</Link>
                {" · "}{line.name} · {baht(line.amount)}
              </li>
            ))}
            {alerts?.moreTherapists ? <li className="text-xs text-muted-foreground">And more. They show here as you set these.</li> : null}
          </ul>
        }
      />,
    );
  }
  for (const person of alerts?.noCommission ?? []) {
    rows.push(
      <Row
        key={`none-${person.staffId}`}
        href={adminStaffProfilePath(person.staffId)}
        leading={<UserRound aria-hidden className="size-4 text-muted-foreground" />}
        title={`${firstNameOf(person.name)} sold ${baht(person.base)} but is in No commission`}
        subtitle="Choose a commission group on their pay plan"
      />,
    );
  }
  for (const person of report.people) {
    if (!person.underFloor) continue;
    rows.push(
      <Row
        key={`floor-${person.staffId}`}
        href={adminStaffProfilePath(person.staffId)}
        leading={<StaffAvatar staff={{ name: person.name, avatarUrl: person.avatarUrl ?? undefined, color: person.color }} className="size-8" />}
        title={`${firstNameOf(person.name)} is under the guaranteed minimum`}
        subtitle={`${baht(person.underFloor.now)}${soFar} of ${baht(person.underFloor.floor)} · topped up when ${label} closes`}
      />,
    );
  }

  for (const warning of report.challengeWarnings) {
    const key = `challenge-${warning.challengeId}`;
    rows.push(
      <Row
        key={key}
        tone="warning"
        open={open === key}
        onClick={() => toggle(key)}
        leading={<AlertTriangle aria-hidden className="size-4 text-amber-700 dark:text-amber-300" />}
        title={`Some ${warning.title} results are incomplete`}
        subtitle="Bonuses are awarded from the figures available. Add a bonus by hand if someone missed out."
        detail={<p className="py-3 text-sm">Incomplete for {firstNames(warning.people)}. Open them under By person to add a bonus.</p>}
      />,
    );
  }

  return (
    <>
      <PayRequests>{rows}</PayRequests>
      {alerts?.partial ? <p className="text-xs text-muted-foreground">Some sales weren’t checked for people in No commission.</p> : null}
      {alerts && !alerts.health.ready ? <p role="status" className="text-xs text-muted-foreground">Past bills are still being checked for lines without a seller. This is done by tomorrow morning at the latest.</p> : null}
      {alerts ? healthNotes(alerts.health).map(({ key, title, text, lines }) => (
        <p key={key} role="status" className="text-xs text-muted-foreground">No seller or therapist: {[title + ".", text, ...(lines ?? [])].join(" ")}</p>
      )) : null}
      <SellerSheet
        open={fixing !== null}
        onOpenChange={(next) => { if (!next) setFixing(null); }}
        paid
        lineName={fixing ? sold(fixing.lines) : ""}
        staff={catalog?.staff}
        current={null}
        viewerStaffId={catalog?.viewerStaffId ?? null}
        onSave={async (sellerId, reason) => {
          const [line, ...more] = fixing?.lines ?? [];
          if (!fixing || !line) return "Open the line again.";
          try {
            if (more.length) {
              await changeAll({ lines: fixing.lines.map(({ orderId, lineId }) => ({ orderId, lineId })), sellerId, reason, idempotencyKey: fixing.key });
            } else {
              await change({ orderId: line.orderId, lineId: line.lineId, expectedSellerId: null, sellerId, reason, idempotencyKey: fixing.key });
            }
            notify(`Seller saved for ${more.length ? `${fixing.lines.length} items` : line.name}.`);
            return null;
          } catch (err) {
            return errorText(err, "That didn’t save. Try again.");
          }
        }}
      />
    </>
  );
}
