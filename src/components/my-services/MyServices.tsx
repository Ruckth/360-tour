import { SignInButton, SignOutButton } from "@clerk/tanstack-react-start";
import { api } from "convex/_generated/api";
import { useConvexAuth, useQuery } from "convex/react";
import { ArrowLeft, LogOut } from "lucide-react";
import type { ReactNode } from "react";
import { adminNavFor, MY_SERVICES } from "@/components/admin/admin-access";
import { useForToday } from "@/components/admin/customers/use-for-today";
import { useMyPayAvailable } from "@/components/staff-pay/use-my-pay";
import { Button, ButtonLink } from "@/components/ui/button";
import { staffDateTime } from "@/shared/format/dates";

/** The way back to the page this person works on (Checkout for a cashier), their pay and Sign out. */
function TopBar() {
  const access = useQuery(api.auth.staffAccess.myAccess, {});
  const myPay = useMyPayAvailable();
  const home = access && adminNavFor(access)[0];
  return (
    <nav aria-label="My account" className="flex min-h-11 flex-wrap items-center gap-2">
      {home ? <ButtonLink href={home.href} variant="outline" className="min-h-11"><ArrowLeft aria-hidden className="size-4" /> {home.label}</ButtonLink> : null}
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

export function MyServices() {
  const { isAuthenticated } = useConvexAuth();
  const appointments = useQuery(api.services.intake.listAssignedFulfillment, useForToday(isAuthenticated ? {} : "skip"));
  return (
    <Page title="My services">
      {appointments === undefined ? <p role="status">Loading your services…</p>
        : appointments === null ? <p>Your sign-in isn’t linked to a therapist yet. Ask the owner to link your sign-in in Therapists.</p>
          : !appointments.length ? <p>No upcoming or active services.</p>
            : <ul className="grid gap-2">
              {appointments.map(appointment => (
                <li key={appointment.id}>
                  <ButtonLink href={`/service-fulfillment/${appointment.id}`} variant="outline" className="h-auto w-full flex-col items-start py-2 text-left whitespace-normal">
                    {forWhom(appointment) ? <span className="font-semibold [overflow-wrap:anywhere]">{forWhom(appointment)}</span> : null}
                    <span className="[overflow-wrap:anywhere]">{appointment.service}</span>
                    <span className="text-muted-foreground">{staffDateTime(appointment.start)} · {appointment.status.replaceAll("_", " ")}</span>
                  </ButtonLink>
                </li>
              ))}
            </ul>}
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
                <dl className="divide-y rounded-md border px-4">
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
