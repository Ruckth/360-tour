import { serviceMinutes } from "convex/shared/appointmentWindow";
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
  if (low === high) return format(low);
  const [lowText, highText] = [format(low), format(high)];
  const symbol = /^\D*/.exec(lowText)![0];
  return `${lowText}–${symbol && highText.startsWith(symbol) ? highText.slice(symbol.length) : highText}`;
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

type LabelledAppointment = { start: number; end: number; serviceDurationMin?: number; addOns?: readonly { name: string }[] };

/**
 * "Thai massage 90 + Hot stones" for a booking with add-ons: the service length (not `end − start`,
 * which includes the add-on minutes), then each add-on. Without add-ons, just the name.
 */
export function serviceWithAddOnsLabel(name: string, appointment: LabelledAppointment) {
  return serviceAndAddOnsName(name, Math.round(serviceMinutes(appointment)), appointment.addOns ?? []);
}

/** "Thai massage 90 + Hot stones" for a service length and its add-ons (booked or being chosen); just the name without any. */
export function serviceAndAddOnsName(name: string, serviceMin: number, addOns: readonly { name: string }[]) {
  return addOns.length ? [`${name} ${serviceMin}`, ...addOns.map((addOn) => addOn.name)].join(" + ") : name;
}

/**
 * "Thai massage · 90′" on the calendar when the service has several lengths, else just its name;
 * "Thai massage 90 + Hot stones" when the booking has add-ons.
 */
export function appointmentServiceLabel(service: (Priced & { name: string }) | undefined, appointment: LabelledAppointment) {
  if (!service) return "Service";
  if (appointment.addOns?.length) return serviceWithAddOnsLabel(service.name, appointment);
  return hasDurations(service) ? `${service.name} · ${Math.round(serviceMinutes(appointment))}′` : service.name;
}
