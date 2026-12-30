import { createFileRoute } from "@tanstack/react-router";
import { MyService } from "@/components/my-services/MyServices";

export const Route = createFileRoute("/service-fulfillment/$appointmentId")({
  head: () => ({ meta: [{ title: "My service" }, { name: "robots", content: "noindex" }] }),
  component: AssignedService,
});

function AssignedService() {
  const { appointmentId } = Route.useParams();
  return <MyService appointmentId={appointmentId} />;
}
