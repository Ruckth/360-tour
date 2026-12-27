import { IntlProvider, useLocale, useMessages, type AbstractIntlMessages } from "use-intl";
import { useMemo, type ReactNode } from "react";

/**
 * Adds messages/commerce (the "Commerce" namespace) to the messages already provided, for the screens
 * below it. The admin layout fetches the English words as a file beside its code (admin-texts.ts).
 */
export function CommerceMessages({ messages, children }: { messages: AbstractIntlMessages; children: ReactNode }) {
  const parent = useMessages();
  const locale = useLocale();
  const merged = useMemo(() => ({ ...parent, ...messages }), [parent, messages]);
  return <IntlProvider locale={locale} messages={merged}>{children}</IntlProvider>;
}
