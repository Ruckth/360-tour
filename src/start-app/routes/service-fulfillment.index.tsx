import { createFileRoute } from "@tanstack/react-router";
import { useConvexAuth, useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import { Button, ButtonLink } from "@/components/ui/button";
import { SignInButton } from "@clerk/tanstack-react-start";
import { useForToday } from "@/components/admin/customers/use-for-today";
import { staffDateTime } from "@/shared/format/dates";

export const Route = createFileRoute("/service-fulfillment/")({
  head: () => ({ meta: [{ title: "My assigned services" }, { name: "robots", content: "noindex" }] }),
  component: AssignedServices,
});

function AssignedServices() {
  const { isAuthenticated, isLoading } = useConvexAuth();
  const appointments = useQuery(api.services.intake.listAssignedFulfillment, useForToday(isAuthenticated ? {} : "skip"));
  return (
    <main className="mx-auto grid max-w-xl gap-4 px-5 py-12">
      <h1 className="text-xl font-semibold">My assigned services</h1>
      {isLoading || (isAuthenticated && appointments === undefined) ? <p role="status">Loading assignments…</p>
        : !isAuthenticated ? <SignInButton mode="modal"><Button className="justify-self-start">Sign in with your staff account</Button></SignInButton>
          : appointments === null ? <p>This account is unavailable for service assignments.</p>
            : !appointments?.length ? <p>No upcoming or active service assignments.</p>
              : <ul className="grid gap-2">
                {appointments.map(appointment => (
                  <li key={appointment.id}>
                    <ButtonLink href={`/service-fulfillment/${appointment.id}`} variant="outline" className="h-auto w-full flex-col items-start py-2">
                      <span>{appointment.service}</span>
                      <span className="text-muted-foreground">{staffDateTime(appointment.start)} · {appointment.status.replaceAll("_", " ")}</span>
                    </ButtonLink>
                  </li>
                ))}
              </ul>}
    </main>
  );
}
