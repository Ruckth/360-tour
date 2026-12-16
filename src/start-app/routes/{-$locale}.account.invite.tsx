import { createFileRoute } from "@tanstack/react-router";
import { AccountInvite } from "@/components/account/AccountInvite";
import { guestHead } from "../guest/guest-route";

export const Route = createFileRoute("/{-$locale}/account/invite")({
  head: ({ matches }) => guestHead(matches, (messages) => ({ title: messages.Account?.inviteTitle })),
  component: AccountInvite,
});
