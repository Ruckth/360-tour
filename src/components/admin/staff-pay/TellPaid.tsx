import { useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import { useStaffAccess } from "@/components/admin/staff-access";
import { useStoredState } from "@/lib/use-stored-state";
import { firstNames, monthName, type MonthReport } from "./month-view";

/**
 * Whether Mark paid also tells people. `shown` while they can be told at all: My pay is open to staff and messages go
 * out. The choice is off at first, and kept for whoever is signed in.
 */
export function useTellPaid({ month, status }: MonthReport) {
  const { email } = useStaffAccess();
  const [stored, remember] = useStoredState(`pay-month-tell:${email ?? ""}`, "0");
  const answer = useQuery(api.notifications.staff.payTelling, status.state === "closed" ? { month } : "skip");
  return { shown: !!answer, tell: !!answer && stored === "1", unreached: answer?.unreached ?? [], setTell: (on: boolean) => remember(on ? "1" : "0") };
}

/** The one box beside Mark paid; it counts for each person's tick too. */
export function TellPaidBox({ report }: { report: MonthReport }) {
  const { shown, tell, unreached, setTell } = useTellPaid(report);
  if (!shown) return null;
  const missed = report.people.filter((person) => unreached.includes(person.staffId)).map((person) => person.name);
  return (
    <div className="grid gap-1">
      <label className="flex min-h-11 cursor-pointer items-center gap-2.5 rounded-md text-sm font-medium focus-within:ring-2 focus-within:ring-ring">
        <input type="checkbox" className="size-4 shrink-0 accent-foreground" checked={tell} onChange={(event) => setTell(event.target.checked)} />
        Tell them {monthName(report.month, report.currentMonth)}’s pay was sent
      </label>
      {tell ? (
        <p className="text-xs text-muted-foreground">
          Goes a minute after each is marked paid, or in the morning: the month and a link to My pay, no amount.{missed.length ? ` No LINE or email for ${firstNames(missed)}.` : ""}
        </p>
      ) : null}
    </div>
  );
}
