import { useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import { rateText, type Group, type PayProgramme } from "convex/shared/staffPay/programme";
import { useMemo } from "react";
import { cn } from "@/lib/utils";
import { baht, percentText } from "./staff-pay-copy";
import { examplePackage, exampleTreatment, packageEarns, sessionEarns, treatmentEarns } from "./rate-examples";

const DISCOUNT_BPS = 1_000;
const HEADING = "text-xs font-medium text-muted-foreground";

/**
 * What the rates of one group earn, as they are being edited: one real treatment as a receipt, and one real package when it
 * is sold and at each visit. It asks for the services and packages only while a group is open, and draws nothing until they
 * are here or when none has a fixed price.
 */
export function RateExamples({ programme, group, unsaved }: { programme: PayProgramme; group: Group; unsaved: boolean }) {
  const services = useQuery(api.services.admin.listServices, { includeArchived: false });
  const sold = useQuery(api.commerce.packages.packages, {});
  const { treatment, pack } = useMemo(() => {
    const draft = { programme, group };
    return { treatment: services ? exampleTreatment(services, draft) : null, pack: services && sold ? examplePackage(sold.packages, services, draft) : null };
  }, [services, sold, programme, group]);
  if (!treatment) return null;
  return (
    <div className="grid gap-x-10 gap-y-5 border-y border-border py-4 sm:grid-cols-2">
      <Receipt treatment={treatment} unsaved={unsaved} />
      {pack ? <Visits pack={pack} unsaved={unsaved} /> : null}
    </div>
  );
}

const Heading = ({ what, unsaved }: { what: string; unsaved: boolean }) => (
  <figcaption className={HEADING}>{what}{unsaved ? " · preview, not saved" : ""}</figcaption>
);

/** The treatment's price down to what counts, and what that earns. */
function Receipt({ treatment: { name, price, rate }, unsaved }: { treatment: NonNullable<ReturnType<typeof exampleTreatment>>; unsaved: boolean }) {
  const sale = treatmentEarns({ price, discountBps: DISCOUNT_BPS, rate });
  const earned = rate.kind === "percent" ? `${rateText(rate)} of ${baht(sale.counted)}`
    : rate.kind === "none" ? "No commission"
      : sale.earned < rate.amount ? `${rateText(rate)}, but never more than is left` : "Each treatment";
  const rows = [[name, baht(price)], [`${percentText(DISCOUNT_BPS)} discount`, `−${baht(sale.discount)}`], ["VAT inside", `−${baht(sale.vat)}`], [earned, baht(sale.earned)]] as const;
  return (
    <figure data-slot="treatment-example" className="grid content-start gap-2">
      <Heading what="A treatment" unsaved={unsaved} />
      <dl className="grid gap-1 text-sm">
        {rows.map(([label, amount], index) => (
          <div key={index} className={cn("flex flex-wrap items-baseline justify-between gap-x-3", index === rows.length - 1 && "border-t border-border pt-1.5 font-semibold")}>
            <dt className={cn("min-w-0 [overflow-wrap:anywhere]", index > 0 && index < rows.length - 1 && "text-muted-foreground")}>{label}</dt>
            <dd className="ms-auto whitespace-nowrap tabular-nums">{amount}</dd>
          </div>
        ))}
      </dl>
    </figure>
  );
}

/** When the package pays: once to whoever sells it, then at each visit to whoever treats. */
function Visits({ pack: { name, price, sessions, treatmentPrice, soldRate, usedRate }, unsaved }: { pack: NonNullable<ReturnType<typeof examplePackage>>; unsaved: boolean }) {
  const onSale = packageEarns(price, soldRate), each = sessionEarns(treatmentPrice, usedRate);
  // At most three stops after the sale: the last one stands for the visits left.
  const shown = Math.min(sessions, 3), left = sessions - shown + 1;
  const stops = [
    { label: "Sold", amount: onSale, who: "seller" },
    ...Array.from({ length: shown }, (_, index) => index === shown - 1 && left > 1
      ? { label: `Visits ${shown}–${sessions}`, amount: each * left, who: "" }
      : { label: `Visit ${index + 1}`, amount: each, who: index ? "" : "therapist" }),
  ];
  return (
    <figure data-slot="package-example" className="grid content-start gap-2">
      <Heading what="A package" unsaved={unsaved} />
      <p className="flex flex-wrap items-baseline justify-between gap-x-3 text-sm">
        <span className="min-w-0 [overflow-wrap:anywhere]">{name}</span>
        <span className="ms-auto whitespace-nowrap tabular-nums">{baht(price)}</span>
      </p>
      <div role="img" aria-label={`${name}: ${baht(onSale)} to the seller when it is sold, then ${baht(each)} to the therapist at each of ${sessions} ${sessions === 1 ? "visit" : "visits"}.`}
        className="grid grid-cols-[repeat(auto-fit,minmax(4.75rem,1fr))] gap-y-3 text-xs">
        {stops.map(({ label, amount, who }, index) => (
          <span key={label} className="grid content-start gap-0.5">
            <span className="mb-1 flex items-center">
              <span className={cn("size-2.5 shrink-0 rounded-full border-2 border-foreground", index === 0 && "bg-foreground")} />
              {index < stops.length - 1 ? <span className="h-px flex-1 bg-muted-foreground/60" /> : null}
            </span>
            <span className="text-muted-foreground">{label}</span>
            <span className="text-sm font-semibold whitespace-nowrap tabular-nums">{amount ? `+${baht(amount)}` : baht(0)}</span>
            {who ? <span className="text-muted-foreground">{who}</span> : null}
          </span>
        ))}
      </div>
    </figure>
  );
}
