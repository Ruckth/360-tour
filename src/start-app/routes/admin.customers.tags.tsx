import { createFileRoute } from "@tanstack/react-router";
import { ManageTags } from "@/components/admin/customers/ManageTags";
import { StartAdminViewError } from "../admin/AdminBoundaries";

export const Route = createFileRoute("/admin/customers/tags")({
  component: ManageTags,
  errorComponent: StartAdminViewError,
});
