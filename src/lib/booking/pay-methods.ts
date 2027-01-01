import type { PublicPayMethod } from "@/lib/booking/guest-switches";

// Apart from the Good to know panel: the line under Book uses these on pages that don't ship it.

const DEFAULT_METHOD_ORDER: readonly PublicPayMethod[] = ["card", "promptpay", "transfer"];
const THAI_METHOD_ORDER: readonly PublicPayMethod[] = ["promptpay", "transfer", "card"];

/** Ordered, deduplicated list of currently enabled public payment methods for a guest locale. */
export function orderedPublicPayMethods(
  methods: readonly PublicPayMethod[],
  locale: string,
): PublicPayMethod[] {
  const order = locale === "th" ? THAI_METHOD_ORDER : DEFAULT_METHOD_ORDER;
  return order.filter((method) => methods.includes(method));
}

/** Formats localized payment method labels ("card or Thai QR (PromptPay)") using Intl.ListFormat. */
export function formatPayMethodList(
  labels: readonly string[],
  locale: string,
): string {
  if (labels.length === 0) return "";
  if (labels.length === 1) return labels[0];
  try {
    if (typeof Intl.ListFormat === "function") {
      return new Intl.ListFormat(locale, { style: "long", type: "disjunction" }).format(labels);
    }
  } catch {
    // Fall back to a plain separator when a runtime lacks ListFormat for the locale.
  }
  return labels.join(" / ");
}
