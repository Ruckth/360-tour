import { createServerFn } from "@tanstack/react-start";
import { isLocale, type Locale } from "@/i18n/routing";
import {
  isRouteMessageGroup,
  type RouteMessageGroup,
  type ShellMessages,
} from "@/lib/i18n/route-messages";

export type RouteMessagesInput<G extends RouteMessageGroup = RouteMessageGroup> = {
  locale: Locale;
  group: G;
};

export function validateRouteMessagesInput(input: unknown): RouteMessagesInput {
  if (!input || typeof input !== "object") {
    throw new Error("Invalid route messages request.");
  }
  const { locale, group } = input as Record<string, unknown>;
  if (typeof locale !== "string" || !isLocale(locale)) {
    throw new Error("Unsupported guest locale.");
  }
  if (!isRouteMessageGroup(group)) {
    throw new Error("Unsupported route message group.");
  }
  return { locale, group };
}

/** Server function returning only the requested route group's namespaces for one locale. */
export const loadRouteMessagesServerFn = createServerFn({ method: "GET" })
  .validator(validateRouteMessagesInput)
  .handler(async ({ data }): Promise<{ messages: ShellMessages }> => {
    const { getRouteScopedMessages } = await import("@/lib/i18n/messages-loader");
    return { messages: getRouteScopedMessages(data.locale, data.group) };
  });
