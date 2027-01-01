import { SignInButton, SignOutButton } from "@clerk/tanstack-react-start";
import { api } from "convex/_generated/api";
import { useConvexAuth, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { ArrowLeft, ChevronRight, LogOut } from "lucide-react";
import type { ReactNode } from "react";
import { adminNavFor, MY_SERVICES } from "@/components/admin/admin-access";
import { useForToday } from "@/components/admin/customers/use-for-today";
import { useMyPayAvailable } from "@/components/staff-pay/use-my-pay";
import { Button, ButtonLink } from "@/components/ui/button";
import { StatusBadge } from "@/components/admin/StatusBadge";
import { Disclosure } from "@/components/ui/disclosure";
import { appointmentStatus } from "@/lib/staff-bookings";
import { resortTodayIso } from "convex/shared/time";
import { staffDate, staffDateTime, staffTime, useResortBusinessDate } from "@/shared/format/dates";

/** The way back to the page this person works on (Checkout for a cashier), their pay and Sign out. */
function TopBar() {
  const access = useQuery(api.auth.staffAccess.myAccess, {});
  const myPay = useMyPayAvailable();
  const home = access && adminNavFor(access)[0];
  return (
    <nav aria-label="My account" className="flex min-h-11 flex-wrap items-center gap-2">
      {home ? <ButtonLink href={home.href} variant="ghost" className="-ms-3 min-h-11"><ArrowLeft aria-hidden className="size-4" /> {home.label}</ButtonLink> : null}
      <span className="ml-auto flex flex-wrap items-center gap-2">
        {myPay ? <ButtonLink href="/my-pay" variant="ghost" className="min-h-11">My pay</ButtonLink> : null}
        <SignOutButton redirectUrl="/admin"><Button variant="ghost" className="min-h-11"><LogOut aria-hidden className="size-4" /> Sign out</Button></SignOutButton>
      </span>
    </nav>
  );
}

function Page({ title, children }: { title: string; children: ReactNode }) {
  const { isAuthenticated, isLoading } = useConvexAuth();
  return (
    <main className="mx-auto grid w-full max-w-xl gap-4 px-5 py-6 sm:py-10">
      {isAuthenticated ? <TopBar /> : null}
      <h1 className="text-xl font-semibold [overflow-wrap:anywhere]">{title}</h1>
      {isLoading ? <p role="status">Loading…</p>
        : isAuthenticated ? children
          : <SignInButton mode="modal"><Button className="min-h-11 justify-self-start">Sign in with your staff account</Button></SignInButton>}
    </main>
  );
}

/** "Mali · Teak Villa": who the service is for, as far as the server says. */
const forWhom = ({ guest, villa }: { guest?: string; villa?: string }) => [guest, villa].filter(Boolean).join(" · ");

type Assigned = NonNullable<FunctionReturnType<typeof api.services.intake.listAssignedFulfillment>>[number];

/** One visit to do: the time first and large, then who and what. `day` for one left open from an earlier day. */
function Visit({ visit, day }: { visit: Assigned; day?: boolean }) {
  return (
    <li>
      <ButtonLink href={`/service-fulfillment/${visit.id}`} variant="ghost" className="h-auto min-h-11 w-full items-start justify-start gap-4 rounded-none px-0 py-3 text-start whitespace-normal">
        <span className="grid shrink-0 justify-items-start">
          <time dateTime={new Date(visit.start).toISOString()} className="text-2xl font-semibold tabular-nums">{staffTime(visit.start)}</time>
          {day ? <span className="text-xs text-muted-foreground">{staffDate(visit.start)}</span> : null}
        </span>
        <span className="grid min-w-0 flex-1 justify-items-start gap-1">
          {forWhom(visit) ? <span className="font-semibold [overflow-wrap:anywhere]">{forWhom(visit)}</span> : null}
          <span className="[overflow-wrap:anywhere]">{visit.service}</span>
          <StatusBadge plain {...appointmentStatus(visit.status)} />
        </span>
        <ChevronRight aria-hidden className="size-4 shrink-0 self-center text-muted-foreground" />
      </ButtonLink>
    </li>
  );
}

/** Today's visits first; each later day is one line with its count. */
function Days({ visits }: { visits: Assigned[] }) {
  const today = useResortBusinessDate();
  const now = visits.filter((visit) => resortTodayIso(visit.start) <= today);
  const later = new Map<string, Assigned[]>();
  for (const visit of visits) {
    const day = resortTodayIso(visit.start);
    if (day > today) later.set(day, [...later.get(day) ?? [], visit]);
  }
  return (
    <div className="grid gap-4">
      <section aria-label="Today" className="grid gap-2">
        <h2 className="text-sm font-semibold">Today</h2>
        {now.length
          ? <ul className="divide-y divide-border border-y border-border">{now.map((visit) => <Visit key={visit.id} visit={visit} day={resortTodayIso(visit.start) < today} />)}</ul>
          : <p className="text-sm text-muted-foreground">Nothing today.</p>}
      </section>
      {later.size ? (
        <div>
          {[...later].map(([day, rows]) => (
            <Disclosure key={day} label={`${staffDate(rows[0].start, { weekday: true })} · ${rows.length}`} className="border-t border-border">
              <ul className="divide-y divide-border">{rows.map((visit) => <Visit key={visit.id} visit={visit} />)}</ul>
            </Disclosure>
          ))}
        </div>
      ) : null}
    </div>
  );
}

export function MyServices() {
  const { isAuthenticated } = useConvexAuth();
  const appointments = useQuery(api.services.intake.listAssignedFulfillment, useForToday(isAuthenticated ? {} : "skip"));
  return (
    <Page title="My services">
      {appointments === undefined ? <p role="status">Loading your services…</p>
        : appointments === null ? <p>Your sign-in isn’t linked to a therapist yet. Ask the owner to link your sign-in in Therapists.</p>
          : !appointments.length ? <p>No upcoming or active services.</p>
            : <Days visits={appointments} />}
    </Page>
  );
}

export function MyService({ appointmentId }: { appointmentId: string }) {
  const { isAuthenticated } = useConvexAuth();
  const service = useQuery(api.services.intake.assignedFulfillment, useForToday(isAuthenticated ? { appointmentId } : "skip"));
  return (
    <Page title={service?.service ?? "My service"}>
      <ButtonLink href={MY_SERVICES} variant="ghost" className="min-h-11 justify-self-start"><ArrowLeft aria-hidden className="size-4" /> My services</ButtonLink>
      {service === undefined ? <p role="status">Loading service details…</p>
        : !service ? <p>This service isn’t open to you now: it’s finished, or someone else does it. Go back to My services.</p>
          : (
            <>
              {forWhom(service) ? <p className="text-lg font-semibold [overflow-wrap:anywhere]">{forWhom(service)}</p> : null}
              <p>{staffDateTime(service.start)}</p>
              {service.answers.length ? (
                <dl className="divide-y divide-border border-y border-border">
                  {service.answers.map(({ key, label, value }) => (
                    <div key={key} className="grid grid-cols-2 gap-3 py-3">
                      <dt>{label}</dt><dd>{typeof value === "boolean" ? (value ? "Yes" : "No") : value}</dd>
                    </div>
                  ))}
                </dl>
              ) : <p>No additional service details were recorded.</p>}
              {service.pending.length ? <p>Pending before the service: {service.pending.join(", ")}</p> : null}
            </>
          )}
    </Page>
  );
}
