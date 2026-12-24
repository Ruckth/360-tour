import { useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { ChevronRight } from "lucide-react";
import { adminStaffTabPath } from "@/components/admin/admin-routes";
import { StaffAvatar } from "@/components/admin/StaffAvatar";
import { StatusBadge } from "@/components/admin/StatusBadge";
import { ButtonLink } from "@/components/ui/button";
import { PaneHeader } from "@/components/ui/layout/pane-header";
import { Spinner } from "@/components/ui/spinner";
import { staffCalendarHref } from "@/lib/staff-links";
import Link from "@/platform/link";
import { ProfileEarnings } from "./ProfileEarnings";
import { ProfileHistory } from "./ProfileHistory";
import { ProfileLevel } from "./ProfileLevel";
import { ProfilePayPlan } from "./ProfilePayPlan";
import { fullDate } from "./staff-pay-copy";

/** A therapist's page: level in the aside; earnings, pay plan and history in the main column. Owner only (StaffPayGate). */
export function StaffProfile({ staffId }: { staffId: Id<"staff"> }) {
  // The Therapists list's own query, so going back and forth keeps one subscription.
  const staff = useQuery(api.services.admin.listStaff, { includeArchived: true });
  const person = staff?.find((row) => row._id === staffId);
  const pay = useQuery(api.services.pay.profile.profile, { staffId });
  const header = pay?.enabled && pay.found ? pay.header : null;
  return (
    <div className="grid gap-5">
      <nav aria-label="Breadcrumb">
        <ol className="flex items-center gap-1 text-xs text-muted-foreground">
          <li>Staff bookings</li>
          <li aria-hidden><ChevronRight className="size-3" /></li>
          <li><Link href={adminStaffTabPath("staff")} className="underline-offset-2 hover:text-foreground hover:underline">Therapists</Link></li>
        </ol>
      </nav>
      {staff === undefined ? (
        <Spinner label="Loading profile" />
      ) : !person ? (
        <p className="text-sm text-muted-foreground">This person isn’t on the team any more. Open Therapists to choose someone else.</p>
      ) : (
        <>
          <div className="flex items-start gap-3">
            <StaffAvatar staff={person} className="mt-0.5 size-11 text-sm" />
            <div className="min-w-0 flex-1">
              <PaneHeader
                level="page"
                title={person.name}
                badge={<StatusBadge tone={person.status === "archived" ? "muted" : "info"} label={person.status === "archived" ? `${person.role} · Archived` : person.role} />}
                description={header ? `Started ${fullDate(header.hireDate)} · ${header.tenureText} · ${header.loginEmail ? `Signs in as ${header.loginEmail}` : "No login linked"}` : undefined}
                actions={<ButtonLink size="sm" variant="outline" href={staffCalendarHref({ staffId })}>Calendar</ButtonLink>}
              />
            </div>
          </div>
          <div className="grid items-start gap-6 xl:grid-cols-[316px_minmax(0,1fr)]">
            <aside aria-label="Level" className="grid gap-4">
              <ProfileLevel staffId={staffId} />
            </aside>
            <div className="grid min-w-0 gap-5">
              <ProfileEarnings staffId={staffId} />
              <ProfilePayPlan staffId={staffId} />
              <ProfileHistory staffId={staffId} />
            </div>
          </div>
        </>
      )}
    </div>
  );
}
