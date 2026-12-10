import { roundMoney } from "convex/shared/money";

const CURRENCY_SYMBOLS: Record<string, string> = {
  THB: "฿",
  USD: "$",
  EUR: "€",
  GBP: "£",
};

const MAX_FORMATTER_CACHE = 32;
const numberFormatCache = new Map<string, Intl.NumberFormat>();

function normalizeNumberLocale(locale?: string): string {
  if (!locale || locale === "en") return "en-US";
  if (locale === "th") return "th-TH";
  return locale;
}

function getNumberFormatter(
  locale: string | undefined,
  options: Intl.NumberFormatOptions,
): Intl.NumberFormat {
  const tag = normalizeNumberLocale(locale);
  const key = `${tag}|${options.style ?? "decimal"}|${options.minimumFractionDigits ?? ""}|${options.maximumFractionDigits ?? ""}`;
  const cached = numberFormatCache.get(key);
  if (cached) return cached;

  let formatter: Intl.NumberFormat;
  try {
    formatter = new Intl.NumberFormat(tag, options);
  } catch {
    formatter = new Intl.NumberFormat("en-US", options);
  }

  if (numberFormatCache.size >= MAX_FORMATTER_CACHE) {
    numberFormatCache.delete(numberFormatCache.keys().next().value!);
  }
  numberFormatCache.set(key, formatter);
  return formatter;
}

export type FormatMoneyOptions = {
  /** BCP-47 or site locale (`"en"`, `"th"`, etc.). Defaults to `"en-US"`. */
  locale?: string;
  /**
   * - `"auto"` (default): whole amounts omit decimals (`"฿12,000"`), fractional amounts show 2 (`"฿2,594.50"`).
   * - `"always"`: always show 2 decimal places (`"฿200.00"`), e.g. for bank transfer / Stripe reconciliation.
   * - `"compact"`: abbreviated chart ticks (`"฿5,000"`, `"฿10K"`, `"฿1M"`).
   */
  decimals?: "auto" | "always" | "compact";
  /**
   * - `"symbol"` (default): `"฿12,000"`, `"$99.50"`, `"SGD 1,500"`.
   * - `"code"`: `"21,675.00 THB"`.
   */
  currencyDisplay?: "symbol" | "code";
};

export type FormatMoneyRangeOptions = FormatMoneyOptions & {
  /** Separator between the low and high amounts. Defaults to `" – "`. */
  separator?: string;
};

export type FormatNumberOptions = {
  /** BCP-47 or site locale (`"en"`, `"th"`, etc.). Defaults to `"en-US"`. */
  locale?: string;
  style?: "decimal" | "percent";
  minimumFractionDigits?: number;
  maximumFractionDigits?: number;
};

/**
 * Formats an integer minor-unit amount (satang for THB, cents for USD/EUR/GBP).
 *
 * Non-integer finite inputs are rounded to the nearest minor unit (ties away from zero),
 * matching `convex/shared/money.ts`. Matches checkout and receipt presentation:
 * - `formatMoney(1200000, "THB")` → `"฿12,000"`
 * - `formatMoney(259450, "THB")` → `"฿2,594.50"`
 * - `formatMoney(-50000, "THB")` → `"-฿500"`
 * - `formatMoney(9950, "USD")` → `"$99.50"`
 * - `formatMoney(150000, "SGD")` → `"SGD 1,500"`
 */
export function formatMoney(
  amountMinor: number,
  currency = "THB",
  options: FormatMoneyOptions = {},
): string {
  if (!Number.isFinite(amountMinor)) return "—";
  const minor = roundMoney(amountMinor);
  const absMinor = Math.abs(minor);
  const decimals = options.decimals ?? "auto";
  // Chart ticks keep the typographic minus sign they used before.
  const sign = minor < 0 && absMinor > 0 ? (decimals === "compact" ? "−" : "-") : "";
  const code = (currency || "THB").trim().toUpperCase();

  let digits: string;
  if (decimals === "compact") {
    const major = absMinor / 100;
    if (major >= 1_000_000) {
      digits = `${(major / 1_000_000).toFixed(1).replace(/\.0$/, "")}M`;
    } else if (major >= 10_000) {
      digits = `${Math.round(major / 1_000)}K`;
    } else {
      const hasFraction = absMinor % 100 !== 0;
      digits = getNumberFormatter(options.locale, {
        minimumFractionDigits: hasFraction ? 2 : 0,
        maximumFractionDigits: 2,
      }).format(major);
    }
  } else {
    const showDecimals = decimals === "always" || absMinor % 100 !== 0;
    digits = getNumberFormatter(options.locale, {
      minimumFractionDigits: showDecimals ? 2 : 0,
      maximumFractionDigits: 2,
    }).format(absMinor / 100);
  }

  if (options.currencyDisplay === "code") {
    return `${sign}${digits} ${code}`;
  }
  const symbol = CURRENCY_SYMBOLS[code];
  return symbol ? `${sign}${symbol}${digits}` : `${sign}${code} ${digits}`;
}

/**
 * Formats an inclusive money range from integer minor units (e.g. `"฿1,000 – ฿2,000"`).
 * Collapses to a single amount when `minMinor` and `maxMinor` round to the same minor unit.
 */
export function formatMoneyRange(
  minMinor: number,
  maxMinor: number,
  currency = "THB",
  options: FormatMoneyRangeOptions = {},
): string {
  const low = roundMoney(minMinor);
  const high = roundMoney(maxMinor);
  if (low === high) return formatMoney(low, currency, options);
  const separator = options.separator ?? " – ";
  return `${formatMoney(low, currency, options)}${separator}${formatMoney(high, currency, options)}`;
}

/** Locale-aware decimal or percent formatting backed by a bounded `Intl.NumberFormat` cache. */
export function formatNumber(value: number, options: FormatNumberOptions = {}): string {
  return getNumberFormatter(options.locale, {
    style: options.style ?? "decimal",
    minimumFractionDigits: options.minimumFractionDigits,
    maximumFractionDigits: options.maximumFractionDigits,
  }).format(value);
}
