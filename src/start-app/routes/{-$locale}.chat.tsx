import { createFileRoute } from "@tanstack/react-router";
import { createServerFn } from "@tanstack/react-start";
import { GuestChatPage } from "@/components/chat/GuestChatPage";
import { ChatLoading } from "@/components/loading/RouteLoading";
import { usePublicMessages } from "@/lib/i18n/use-public-messages";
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
    const [{ getPublicService }, { getStartVilla }] = await Promise.all([
      import("@/lib/server/services"),
      import("../villas.server"),
    ]);
    return loadStartChatData(data, { getPublicService, getVilla: getStartVilla });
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
  const { service, property } = Route.useLoaderData();
  const { draft, minutes } = usePublicMessages().ServiceCatalog;
  return <GuestChatPage service={service} property={property} draftTemplate={draft} minutesLabel={minutes} />;
}
