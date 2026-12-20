import { createFileRoute } from "@tanstack/react-router";
import { AskAiView } from "@/components/admin/ask-ai/AskAiView";
import { StartAdminViewError } from "../admin/AdminBoundaries";

export const Route = createFileRoute("/admin/ask-ai")({
  component: StartAdminAskAiRoute,
  errorComponent: StartAdminViewError,
});

function StartAdminAskAiRoute() {
  return <AskAiView />;
}
