import { createFileRoute } from "@tanstack/react-router";
import { createServerFn } from "@tanstack/react-start";
import { GuestChatPage } from "@/components/chat/GuestChatPage";
import { RouteMessages } from "@/components/global/RouteMessages";
import { ChatLoading } from "@/components/loading/RouteLoading";
import { resort } from "@/lib/data/resort-config";
import {
  chatQuery,
  guestHead,
  guestLocaleContext,
  guestSearch,
  loadStartChatData,
  validateChatInput,
} from "../guest/guest-route";

export const loadStartChatServerFn = createServerFn({ method: "GET" })
  .validator(validateChatInput)
  .handler(async ({ data }) => {
    const [{ getPublicService }, { getStartVilla }, { getRouteScopedMessages }] = await Promise.all([
      import("@/lib/server/services"),
      import("../villas.server"),
      import("@/lib/i18n/messages-loader"),
    ]);
    const chat = await loadStartChatData(data, { getPublicService, getVilla: getStartVilla });
    return { ...chat, messages: getRouteScopedMessages(data.locale, "chat") };
  });

export const Route = createFileRoute("/{-$locale}/chat")({
  validateSearch: guestSearch,
  beforeLoad: guestLocaleContext,
  loaderDeps: ({ search }) => chatQuery(search),
  loader: ({ context, deps }) => loadStartChatServerFn({ data: { locale: context.guestLocale, ...deps } }),
  head: ({ matches }) => guestHead(matches, (messages) => ({
    title: `${resort.name} - ${messages.Resort.location}`,
  })),
  pendingComponent: ChatLoading,
  component: StartChat,
});

function StartChat() {
  const { service, property, messages } = Route.useLoaderData();
  const { draft, minutes } = messages.ServiceCatalog;
  return (
    <RouteMessages messages={messages}>
      <GuestChatPage service={service} property={property} draftTemplate={draft} minutesLabel={minutes} />
    </RouteMessages>
  );
}
