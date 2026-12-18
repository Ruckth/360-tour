import { UserRound } from "lucide-react";
import { Children, useState, type ReactNode } from "react";
import { useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import { firstNameOf } from "convex/shared/staffPay/rules";
import { adminStaffProfilePath } from "@/components/admin/admin-routes";
import { StaffAvatar } from "@/components/admin/StaffAvatar";
import { Button } from "@/components/ui/button";
import { Row } from "@/components/ui/layout/row";
import { Toast, useToast } from "@/components/ui/toast";
import { useRouter } from "@/platform/navigation";
import { formatMoney } from "@/shared/format";
import { formatDate } from "@/shared/format/dates";
import { ApproveLevelSheet, type PendingPayRequestItem } from "./ApproveLevelSheet";

function rowTitle(item: PendingPayRequestItem): string {
  const name = firstNameOf(item.staff.name);
  if (item.request.kind === "step_down") {
    return `${name} is below the ${item.fromLevel.name} keep bar`;
  }
  return `${name} met the rule for ${item.toLevel.name}`;
}

function rowSubtitle(item: PendingPayRequestItem): string {
  const startShort = formatDate(item.request.applied ? item.request.effectiveFrom : item.startDate, { style: "short" });
  if (item.request.kind === "step_down") {
    return `${item.monthsText} · needs your approval`;
  }
  if (item.request.applied) {
    return `${item.toLevel.name} from ${startShort} · salary waits for you`;
  }
  if (item.request.salary !== null) {
    return `${item.monthsText} · level and salary need your approval`;
  }
  return `${item.monthsText} · level change needs your approval`;
}

/**
 * Pending level-up and step-down approvals in Pay › Month › Needs you, followed by the month's other rows
 * (`children`, each a `Row`) in the same divided list. Hidden when there is nothing to show.
 */
export function PayRequests({ children }: { children?: ReactNode }) {
  const pending = useQuery(api.services.pay.levels.pending, {});
  const router = useRouter();
  const toast = useToast();
  const [activeId, setActiveId] = useState<string | null>(null);

  const requests = pending && pending.enabled ? pending.requests : [];
  const activeItem = requests.find((item) => item.request._id === activeId) ?? null;

  function handleApproved({
    item,
    effectiveFrom,
    salary,
    salaryChanged,
  }: {
    item: PendingPayRequestItem;
    effectiveFrom: string;
    salary: number | null;
    salaryChanged: boolean;
  }) {
    const name = firstNameOf(item.staff.name);
    const dateText = formatDate(effectiveFrom, { style: "medium" });
    const message = item.request.applied && effectiveFrom !== item.request.effectiveFrom && salary !== null
      ? salaryChanged ? `${name}’s salary changes to ${formatMoney(salary)} from ${dateText}.` : `${name}’s salary stays at ${formatMoney(salary)}.`
      : item.request.kind === "step_down"
      ? `${name} moves to ${item.toLevel.name} from ${dateText}.`
      : salary !== null && salaryChanged
        ? `${name} is ${item.toLevel.name} from ${dateText}. Salary ${formatMoney(salary)} approved.`
        : salary !== null
          ? `${name} is ${item.toLevel.name} from ${dateText}. Salary stays ${formatMoney(salary)}.`
          : `${name} is ${item.toLevel.name} from ${dateText}.`;
    toast.show(message, {
      label: "View profile", icon: UserRound,
      run: () => router.push(adminStaffProfilePath(item.request.staffId)),
    });
  }

  function handleDeclined(item: PendingPayRequestItem) {
    const name = firstNameOf(item.staff.name);
    toast.show(
      `${name}’s ${item.request.kind === "step_down" ? "step-down" : "level-up"} request declined.`,
      {
        label: "View profile", icon: UserRound,
        run: () => router.push(adminStaffProfilePath(item.request.staffId)),
      },
    );
  }

  return (
    <>
      {requests.length > 0 || Children.count(children) > 0 ? (
        <section aria-labelledby="pay-needs-you" className="grid gap-2">
          <h3
            id="pay-needs-you"
            className="text-xs font-semibold tracking-wider text-muted-foreground uppercase"
          >
            Needs you
          </h3>
          <ul
            aria-label="Needs you"
            className="divide-y divide-border overflow-hidden rounded-lg border border-border bg-background"
          >
            {requests.map((item) => (
              <Row
                key={item.request._id}
                tone="warning"
                onClick={() => setActiveId(item.request._id)}
                leading={
                  <StaffAvatar
                    staff={{
                      name: item.staff.name,
                      avatarUrl: item.staff.avatarUrl ?? undefined,
                      color: item.staff.color,
                    }}
                    className="size-8"
                  />
                }
                title={rowTitle(item)}
                subtitle={rowSubtitle(item)}
                meta={
                  <Button size="sm" asChild>
                    <span>Review</span>
                  </Button>
                }
              />
            ))}
            {children}
          </ul>
        </section>
      ) : null}

      <ApproveLevelSheet
        item={activeItem}
        open={activeItem !== null}
        onOpenChange={(next) => {
          if (!next) setActiveId(null);
        }}
        onApproved={handleApproved}
        onDeclined={handleDeclined}
      />

      <Toast
        current={toast.current}
        busy={toast.busy}
        error={toast.error}
        run={toast.run}
        dismiss={toast.dismiss}
      />
    </>
  );
}
