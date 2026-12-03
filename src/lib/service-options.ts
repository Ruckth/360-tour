import { serviceOptionBounds, serviceOptions, type ServiceOption } from "convex/shared/serviceOptions";

export { serviceOptions, type ServiceOption };
type Priced = ServiceOption & { options?: readonly ServiceOption[] };

export const hasDurations = (service: Priced) => serviceOptions(service).length > 1;

/** The option with this length, else the default (the service's own length and price). */
export function serviceOption(service: Priced, durationMin?: number): ServiceOption {
  const options = serviceOptions(service);
  return options.find((option) => option.durationMin === durationMin)
    ?? options.find((option) => option.durationMin === service.durationMin)
    ?? options[0];
}

/** "60 / 90 / 120 min", or "60 min" for one length. */
export function durationList(service: Priced, unit = "min") {
  return `${serviceOptions(service).map((option) => option.durationMin).join(" / ")} ${unit}`;
}

/** "60–120 min", or "60 min" for one length. */
export function durationSpan(service: Priced, unit = "min") {
  const options = serviceOptions(service);
  const [first, last] = [options[0].durationMin, options[options.length - 1].durationMin];
  return `${first === last ? first : `${first}–${last}`} ${unit}`;
}

export function formatMoneySpan(low: number, high: number, format: (amount: number) => string) {
  if (low === high) return format(low);
  const [lowText, highText] = [format(low), format(high)];
  const symbol = /^\D*/.exec(lowText)![0];
  return `${lowText}–${symbol && highText.startsWith(symbol) ? highText.slice(symbol.length) : highText}`;
}

/** Single option price: "฿900" for fixed or "฿900–฿1,200" for ranged. */
export function formatOptionPrice(option: Pick<ServiceOption, "price" | "rangedPrice">, format: (amount: number) => string) {
  if (!option.rangedPrice) return format(option.price);
  return `${format(option.rangedPrice.minimum)}–${format(option.rangedPrice.maximum)}`;
}

function priceBounds(service: Priced) {
  const bounds = serviceOptions(service).map(serviceOptionBounds);
  return [
    Math.min(...bounds.map((item) => item.minimum)),
    Math.max(...bounds.map((item) => item.maximum)),
  ] as const;
}

/** "฿800–1,400" (the symbol once), or "฿800" when every length costs the same fixed amount. */
export function priceSpan(service: Priced, format: (amount: number) => string) {
  const [low, high] = priceBounds(service);
  return formatMoneySpan(low, high, format);
}

/** "from ฿800" when prices differ across lengths or ranges, else just the price. */
export function priceFrom(service: Priced, format: (amount: number) => string, from = (price: string) => `from ${price}`) {
  const options = serviceOptions(service);
  if (options.length === 1 && options[0].rangedPrice) {
    return formatOptionPrice(options[0], format);
  }
  const [low, high] = priceBounds(service);
  return low === high ? format(low) : from(format(low));
}

/** Per-minute rate of the shortest priced length, rounded to ฿50, for a new length. */
export function suggestedPrice(options: readonly ServiceOption[], durationMin: number) {
  const base = options.filter((option) => option.durationMin > 0 && option.price > 0).sort((a, b) => a.durationMin - b.durationMin)[0];
  return base ? Math.round((base.price * durationMin) / base.durationMin / 5000) * 5000 : 0;
}

/** "Thai massage · 90′" on the calendar when the service has several lengths, else just its name. */
export function appointmentServiceLabel(service: (Priced & { name: string }) | undefined, appointment: { start: number; end: number }) {
  if (!service) return "Service";
  return hasDurations(service) ? `${service.name} · ${Math.round((appointment.end - appointment.start) / 60_000)}′` : service.name;
}
