import { createFileRoute } from "@tanstack/react-router";
import { useConvexAuth, useQuery } from "convex/react";
import { useForToday } from "@/components/admin/customers/use-for-today";
import { api } from "convex/_generated/api";
import { Button, ButtonLink } from "@/components/ui/button";
import { staffDateTime } from "@/shared/format/dates";
import { SignInButton } from "@clerk/tanstack-react-start";

export const Route = createFileRoute("/service-fulfillment/$appointmentId")({
  head: () => ({ meta: [{ title: "Assigned service" }, { name: "robots", content: "noindex" }] }),
  component: AssignedService,
});

function AssignedService() {
  const { appointmentId } = Route.useParams();
  const { isAuthenticated, isLoading } = useConvexAuth();
  const service = useQuery(api.services.intake.assignedFulfillment, useForToday(isAuthenticated ? { appointmentId } : "skip"));

  return (
    <main className="mx-auto grid max-w-xl gap-4 px-5 py-12">
      <ButtonLink href="/service-fulfillment" variant="ghost" className="justify-self-start">My assigned services</ButtonLink>
      <h1 className="text-xl font-semibold">{service?.service ?? "Assigned service"}</h1>
      {isLoading || (isAuthenticated && service === undefined) ? <p role="status">Loading service details…</p>
        : !isAuthenticated ? <SignInButton mode="modal"><Button className="justify-self-start">Sign in with your staff account</Button></SignInButton>
          : !service ? <p>Service details are unavailable for this account.</p>
            : (
              <>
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
    </main>
  );
}
