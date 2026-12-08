"use client";

import { IntlProvider, useLocale, useMessages, type AbstractIntlMessages } from "@/platform/intl";
import type { ShellMessages } from "@/lib/i18n/route-messages";
import { useMemo, type ReactNode } from "react";

/**
 * Merges route-scoped translation namespaces (loaded by the owning route's server loader)
 * onto the root shell's shared guest messages so SSR and client hydration stay consistent.
 */
export function RouteMessages({
  messages,
  children,
}: {
  messages: ShellMessages | AbstractIntlMessages;
  children?: ReactNode;
}) {
  const parent = useMessages();
  const locale = useLocale();
  const merged = useMemo(
    () => ({ ...parent, ...messages }) as AbstractIntlMessages,
    [parent, messages],
  );
  return (
    <IntlProvider locale={locale} messages={merged} timeZone="Asia/Bangkok">
      {children}
    </IntlProvider>
  );
}
