import { createFileRoute } from "@tanstack/react-router";
import { HowToPage } from "@/components/admin/how-to/HowToPage";
import { StartAdminViewError } from "../admin/AdminBoundaries";

export const Route = createFileRoute("/admin/how-to/$guide")({
  component: StartAdminHowToRoute,
  errorComponent: StartAdminViewError,
});

function StartAdminHowToRoute() {
  const { guide } = Route.useParams();
  return <HowToPage key={guide} id={guide} />;
}
