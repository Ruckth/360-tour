import { createFileRoute } from "@tanstack/react-router";
import { HowToList } from "@/components/admin/how-to/HowToList";
import { StartAdminViewError } from "../admin/AdminBoundaries";

export const Route = createFileRoute("/admin/how-to/")({
  component: HowToList,
  errorComponent: StartAdminViewError,
});
