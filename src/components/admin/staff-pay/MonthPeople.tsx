import { useMutation } from "convex/react";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { PAY_REASON_MAX, reasonProblem } from "convex/shared/staffPay/month";
import { SALE_TYPES } from "convex/shared/staffPay/programme";
import { firstNameOf } from "convex/shared/staffPay/rules";
import { Plus, X } from "lucide-react";
import { useState } from "react";
import { adminStaffPayPath, adminStaffProfilePath } from "@/components/admin/admin-routes";
import { StaffAvatar } from "@/components/admin/StaffAvatar";
import { Button, ButtonLink } from "@/components/ui/button";
import { Row } from "@/components/ui/layout/row";
import { ReasonField } from "@/components/ui/reason-field";
import type { useToast } from "@/components/ui/toast";
import Link from "@/platform/link";
import { errorText } from "@/shared/format/errors";
import { AdjustmentForm } from "./AdjustmentForm";
import { LevelMedal } from "./LevelMedal";
import { monthName, payTerms, type MonthPerson, type MonthReport } from "./month-view";
import { LIST, SALE_TYPE_META, baht } from "./staff-pay-copy";

type Notify = ReturnType<typeof useToast>["show"];
type Line = MonthPerson["lines"][number];

const REMOVE_CHIPS = ["Entered twice", "Wrong amount", "Wrong person"] as const;
const KIND_TEXT = { bonus: "Challenge bonus", top_up: "Top-up", adjustment: "Adjustment" } as const;

/** "By person": one row per person with their month total; opening it shows the breakdown, lines and adjustments. */
export function MonthPeople({ report, notify }: { report: MonthReport; notify: Notify }) {
  const [open, setOpen] = useState<Id<"staff"> | null>(null);
  const label = monthName(report.month, report.currentMonth);
  const heading = report.month === report.currentMonth ? `By person · ${label} so far` : `By person · ${label}`;
  if (!report.people.length) {
    return (
      <section aria-labelledby="pay-by-person" className="grid gap-2 rounded-lg border border-dashed border-border p-4">
        <h3 id="pay-by-person" className="text-sm font-semibold">No pay plans yet</h3>
        <p className="text-sm text-muted-foreground">
          Add levels and groups, then set each person’s pay plan on their profile.{" "}
          <Link href={adminStaffPayPath("levels")} className="font-medium text-primary underline-offset-2 hover:underline">Levels</Link>
          {" · "}
          <Link href={adminStaffPayPath("groups")} className="font-medium text-primary underline-offset-2 hover:underline">Commission groups</Link>
        </p>
      </section>
    );
  }
  return (
    <section aria-labelledby="pay-by-person" className="grid gap-2">
      <h3 id="pay-by-person" className="text-sm font-semibold">{heading}</h3>
      <ul aria-label="By person" className={LIST}>
        {report.people.map((person) => (
          <Row
            key={person.staffId}
            open={open === person.staffId}
            onClick={() => setOpen((now) => (now === person.staffId ? null : person.staffId))}
            leading={<StaffAvatar staff={{ name: person.name, avatarUrl: person.avatarUrl ?? undefined, color: person.color }} className="size-8" />}
            title={
              <span className="inline-flex items-center gap-1.5">
                {person.name}
                {person.level ? <LevelMedal level={person.level} size="sm" /> : null}
              </span>
            }
            subtitle={subtitle(person)}
            meta={
              <span className="grid text-end">
                <span className="text-sm font-semibold tabular-nums">{baht(person.total)}</span>
                <span className="text-[11px] text-muted-foreground tabular-nums">{baht(person.commissionTotal)} commission</span>
              </span>
            }
            detail={<PersonDetail person={person} report={report} notify={notify} />}
          />
        ))}
      </ul>
    </section>
  );
}

function subtitle(person: MonthPerson) {
  const parts = [person.level?.name, `${person.groupName} group`, payTerms(person)];
  if (!person.onTeam) parts.push("not on the team this month");
  return parts.filter(Boolean).join(" · ");
}

function PersonDetail({ person, report, notify }: { person: MonthPerson; report: MonthReport; notify: Notify }) {
  const [adding, setAdding] = useState(false);
  const editable = report.status.state === "open";
  const label = monthName(report.month, report.currentMonth);
  const earned = SALE_TYPES.filter((type) => person.commission[type] !== 0);
  const first = firstNameOf(person.name);
  return (
    <div className="grid gap-3 py-3 text-sm">
      {earned.length ? (
        <dl aria-label={`${first}’s commission by type`} className="flex flex-wrap gap-x-4 gap-y-1">
          {earned.map((type) => (
            <div key={type} className="flex gap-1.5">
              <dt className="text-muted-foreground">{SALE_TYPE_META[type].short}</dt>
              <dd className="font-medium tabular-nums">{baht(person.commission[type])}</dd>
            </div>
          ))}
        </dl>
      ) : (
        <p className="text-muted-foreground">No commission in {label}.</p>
      )}
      {person.salary.monthFigure === null ? (
        <p className="text-xs text-muted-foreground">Daily and hourly pay isn’t totalled: pay it from your own attendance records.</p>
      ) : null}
      {person.lines.length || person.pendingTopUp || person.pendingBonuses.length ? (
        <ul aria-label={`${first}’s bonuses, top-ups and adjustments`} className="grid gap-1">
          {person.lines.map((line) => <LineItem key={line.lineId} line={line} removable={editable && line.kind === "adjustment"} notify={notify} />)}
          {person.pendingTopUp ? (
            <li className="flex flex-wrap items-baseline gap-x-2 text-muted-foreground">
              <span className="min-w-0 flex-1">Top-up to guaranteed minimum · when {label} closes</span>
              <span className="tabular-nums">{baht(person.pendingTopUp)}</span>
            </li>
          ) : null}
          {person.pendingBonuses.map((bonus) => (
            <li key={bonus.challengeId} className="flex flex-wrap items-baseline gap-x-2 text-muted-foreground">
              <span className="min-w-0 flex-1">{bonus.label} · challenge bonus when {label} closes</span>
              <span className="tabular-nums">{baht(bonus.amount)}</span>
            </li>
          ))}
        </ul>
      ) : null}
      {editable && adding ? (
        <AdjustmentForm staffId={person.staffId} month={report.month} name={first} onSaved={(message) => { setAdding(false); notify(message); }} />
      ) : null}
      <div className="flex flex-wrap gap-2">
        {editable && !adding ? (
          <Button size="sm" variant="outline" onClick={() => setAdding(true)}>
            <Plus aria-hidden className="size-4" />
            Add bonus or deduction
          </Button>
        ) : null}
        {editable && adding ? <Button size="sm" variant="ghost" onClick={() => setAdding(false)}>Cancel</Button> : null}
        <ButtonLink size="sm" variant="ghost" href={adminStaffProfilePath(person.staffId)}>Open profile</ButtonLink>
      </div>
    </div>
  );
}

function LineItem({ line, removable, notify }: { line: Line; removable: boolean; notify: Notify }) {
  const remove = useMutation(api.services.pay.months.removeAdjustment);
  const [reason, setReason] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  async function confirm() {
    const problem = reasonProblem(reason ?? "");
    if (problem) {
      setError(problem);
      return;
    }
    setSaving(true);
    setError("");
    try {
      await remove({ lineId: line.lineId, reason: (reason ?? "").trim() });
      notify(`Removed “${line.label}”.`);
    } catch (err) {
      setError(errorText(err, "Couldn’t remove it. Try again."));
      setSaving(false);
    }
  }
  return (
    <li className="grid gap-2">
      <div className="flex flex-wrap items-center gap-x-2">
        <span className="min-w-0 flex-1">
          <span className="font-medium">{line.label}</span>
          <span className="text-muted-foreground"> · {KIND_TEXT[line.kind]}{line.reason && line.kind === "adjustment" ? ` · ${line.reason}` : ""}</span>
        </span>
        <span className="font-medium tabular-nums">{baht(line.amount)}</span>
        {removable && reason === null ? (
          <Button variant="ghost" size="icon" className="size-8" aria-label={`Remove ${line.label}`} onClick={() => setReason("")}>
            <X aria-hidden className="size-4" />
          </Button>
        ) : null}
      </div>
      {reason !== null ? (
        <div className="grid gap-2 rounded-md border border-border p-3">
          <p className="text-sm">Remove “{line.label}”?</p>
          <ReasonField value={reason} onChange={setReason} chips={REMOVE_CHIPS} maxLength={PAY_REASON_MAX} disabled={saving} compact />
          {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="outline" disabled={saving} onClick={() => void confirm()}>Remove</Button>
            <Button size="sm" variant="ghost" disabled={saving} onClick={() => { setReason(null); setError(""); }}>Keep it</Button>
          </div>
        </div>
      ) : null}
    </li>
  );
}
