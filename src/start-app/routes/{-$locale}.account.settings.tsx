import { createFileRoute } from "@tanstack/react-router";
import { AccountSettings } from "@/components/account/AccountSettings";
import { guestHead } from "../guest/guest-route";

export const Route = createFileRoute("/{-$locale}/account/settings")({
  head: ({ matches }) => guestHead(matches, (messages) => ({ title: messages.Account?.settingsTitle })),
  component: AccountSettings,
});
