import { createFileRoute } from "@tanstack/react-router";
import { AccountOverview } from "@/components/account/AccountOverview";

export const Route = createFileRoute("/{-$locale}/account/")({
  component: AccountOverview,
});
