import {
  createFileRoute,
  notFound,
  redirect,
  useRouter,
  type ErrorComponentProps,
  type NotFoundRouteProps,
} from "@tanstack/react-router";
import { createServerFn } from "@tanstack/react-start";
import { Suspense } from "react";
import { RouteMessages } from "@/components/global/RouteMessages";
import { RoomDetailClient } from "@/components/rooms/RoomDetailClient";
import { globalNotFound, isRouteNotFound, NOINDEX_META } from "../not-found";
import { StartRoomError, StartRoomNotFound } from "../guest/StartRoomBoundaries";
import {
  buildRoomHead,
  buildRoomHeaders,
  loadStartRoomData,
  resolveRoomLocale,
  roomTourRenderer,
  StartRoomLoadError,
  StartRoomUnavailableError,
  validateRoomInput,
  validateRoomSearch,
  type StartRoomServerResult,
} from "../guest/room-route";
import { resortFactsFrom } from "../guest/guest-route";

export const loadStartRoomServerFn = createServerFn({ method: "GET" })
  .validator(validateRoomInput)
  .handler(async ({ data }): Promise<StartRoomServerResult> => {
    // Dynamic imports keep server-only Convex reads, response helpers and the all-locale
    // dictionary loader inside the server boundary and out of browser bundles.
    const [
      { getStartVilla, villaCacheHeader, VillaUnavailableError },
      { getLocalizedResort, getPublicMessages, getRouteScopedMessages },
      { siteUrl },
      { getRequest, setResponseHeader, setResponseStatus },
    ] = await Promise.all([
      import("../villas.server"),
      import("@/lib/i18n/server-content"),
      import("@/lib/site-url"),
      import("@tanstack/react-start/server"),
    ]);

    const result = await loadStartRoomData(data, {
      getStartVilla,
      villaCacheHeader,
      isVillaUnavailableError: (error): error is InstanceType<typeof VillaUnavailableError> =>
        error instanceof VillaUnavailableError,
      getLocalizedResort,
      getPublicMessages,
      siteUrl,
      getRequest,
      getTourModulePreloads: async (renderer) => (await import("../guest/tour-preloads.server")).tourModulePreloads[renderer],
      setResponseHeader,
      setResponseStatus,
      env: process.env,
    });
    if (result.status !== "ok") return result;
    return {
      ...result,
      data: { ...result.data, messages: getRouteScopedMessages(data.locale, "room") },
    };
  });

export const Route = createFileRoute("/{-$locale}/rooms/$id")({
  validateSearch: validateRoomSearch,
  beforeLoad: ({ params, search }) => {
    const resolution = resolveRoomLocale(params.locale);
    if (resolution.kind === "redirect") {
      throw redirect({
        to: "/{-$locale}/rooms/$id",
        params: { locale: undefined, id: params.id },
        search,
        statusCode: 308,
      });
    }
    if (resolution.kind === "invalid") {
      // An unknown prefix is an unmatched URL: the global 404, not "Property not found".
      throw globalNotFound();
    }
    return { roomLocale: resolution.locale };
  },
  loader: async ({ params, context }) => {
    const result = await loadStartRoomServerFn({
      data: { slug: params.id, locale: context.roomLocale },
    });
    if (result.status === "not_found") {
      throw notFound({ data: result.notFound });
    }
    if (result.status === "unavailable") {
      throw new StartRoomUnavailableError(result);
    }
    if (result.status === "error") {
      throw new StartRoomLoadError(result);
    }
    return result.data;
  },
  // A missing villa keeps the root's localized title and is never indexed.
  head: ({ loaderData, match, matches }) => (isRouteNotFound(match) ? { meta: [NOINDEX_META] } : buildRoomHead(loaderData, match?.search, resortFactsFrom(matches))),
  headers: ({ loaderData }) => buildRoomHeaders(loaderData),
  component: StartRoomRouteComponent,
  notFoundComponent: StartRoomRouteNotFound,
  errorComponent: StartRoomRouteError,
});

function StartRoomRouteComponent() {
  const data = Route.useLoaderData();
  const renderer = roomTourRenderer(data.pannellumAvailable, Route.useSearch());
  return (
    <RouteMessages messages={data.messages ?? {}}>
      <Suspense fallback={<div className="min-h-screen px-5 py-24">{data.loadingLabel}</div>}>
        <RoomDetailClient property={data.villa} renderer={renderer} />
      </Suspense>
    </RouteMessages>
  );
}

function StartRoomRouteNotFound({ data }: NotFoundRouteProps) {
  return <StartRoomNotFound data={data} />;
}

function StartRoomRouteError({ error, reset }: ErrorComponentProps) {
  const router = useRouter();
  return (
    <StartRoomError
      error={error}
      onRetry={() => {
        reset();
        void router.invalidate();
      }}
    />
  );
}
