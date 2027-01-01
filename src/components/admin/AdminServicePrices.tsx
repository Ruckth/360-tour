import { useMutation } from "convex/react";
import { api } from "convex/_generated/api";
import type { Doc } from "convex/_generated/dataModel";
import { satangToBaht } from "convex/shared/money";
import { useEffect, useState, type FormEvent } from "react";
import { ConflictNotice, showClash } from "@/components/admin/ConflictNotice";
import { useLiveDraft } from "@/components/admin/use-live-draft";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { parseMoneyInput } from "@/lib/money-input";
import { formatOptionPrice, serviceOptions, type ServiceOption } from "@/lib/service-options";
import { formatMoney } from "@/shared/format";
import { errorText } from "@/shared/format/errors";

type Service = Doc<"services">;
type Row = { key: string; service: Service; option: ServiceOption; label: string };
/** The price boxes, one per fixed-price length. */
type Prices = Record<string, string>;

/** "1,200" and "1200.00" are the same price; something that isn't a price stays as typed. */
const sameAmount = (_: string, text: string) => {
  const satang = parseMoneyInput(text);
  return Number.isNaN(satang) ? `?${text.trim()}` : String(satang);
};

/** Every length's price in one list, saved together. A price nobody typed over here follows what is saved. */
export function ServicePrices({ services, onDirtyChange }: { services: Service[]; onDirtyChange: (dirty: boolean) => void }) {
  const save = useMutation(api.services.commands.setServicePrices.setServicePrices);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  // What each typed-over box was for, so one whose length goes away is said, not dropped silently.
  const [typed, setTyped] = useState<Record<string, string>>({});

  const groups = services.map((service) => ({
    service,
    rows: serviceOptions(service).map((option): Row => ({
      key: `${service._id}:${option.durationMin}`, service, option, label: `${service.name}, ${option.durationMin} min`,
    })),
  }));
  const fixed = groups.flatMap((group) => group.rows).filter((row) => !row.option.rangedPrice);
  const live: Prices = Object.fromEntries(fixed.map((row) => [row.key, String(satangToBaht(row.option.price))]));
  const form = useLiveDraft<Prices>(live, 0, sameAmount);
  const changed = fixed.filter((row) => form.mine.includes(row.key));
  const clashed = fixed.filter((row) => form.clash.includes(row.key));
  const invalid = changed.filter((row) => Number.isNaN(parseMoneyInput(form.draft[row.key])));
  const gone = Object.keys(typed).filter((key) => !(key in live)).map((key) => typed[key]);
  const dirty = changed.length > 0;
  const money = (row: Row, text: string) => {
    const satang = parseMoneyInput(text);
    return Number.isNaN(satang) ? text : formatMoney(satang, row.service.currency);
  };

  useEffect(() => onDirtyChange(dirty), [dirty, onDirtyChange]);

  function type(row: Row, text: string) {
    setNotice("");
    setError("");
    setTyped((current) => ({ ...current, [row.key]: row.label }));
    form.set(row.key, text);
  }

  function reset() {
    form.reset();
    setTyped({});
    setError("");
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!dirty || clashed.length || invalid.length || saving) return;
    setSaving(true);
    setError("");
    try {
      let updated = 0;
      await form.send(Object.fromEntries(changed.map((row) => [row.key, form.draft[row.key]])), async () => {
        ({ updated } = await save({
          prices: changed.map((row) => ({
            serviceId: row.service._id,
            durationMin: row.option.durationMin,
            price: parseMoneyInput(form.draft[row.key]),
            expected: parseMoneyInput(form.base[row.key]),
          })),
        }));
      });
      setTyped({});
      setNotice(updated === 1 ? "Saved prices for 1 service." : `Saved prices for ${updated} services.`);
    } catch (err) {
      setError(errorText(err, "Could not save."));
      showClash();
    } finally {
      setSaving(false);
    }
  }

  if (!services.length) return <p className="px-4 py-10 text-center text-sm text-muted-foreground">No active services yet.</p>;

  return (
    <form onSubmit={submit} noValidate>
      {clashed.length && !saving ? (
        <ConflictNotice onReload={() => { form.keepMine(); setError(""); }} onTakeTheirs={() => { form.takeTheirs(); setError(""); }}
          differences={clashed.map((row) => ({ label: row.label, theirs: money(row, live[row.key]), mine: money(row, form.draft[row.key]) }))}>
          Someone else changed a price you are editing. Choose which to keep.
        </ConflictNotice>
      ) : null}
      <table className="w-full max-w-xl border-collapse text-sm">
        <thead>
          <tr className="border-b border-border">
            <th scope="col" className="admin-eyebrow px-4 py-2 text-start">Length</th>
            <th scope="col" className="admin-eyebrow px-2 py-2 text-end">Now</th>
            <th scope="col" className="admin-eyebrow w-36 px-4 py-2 text-start">New price</th>
          </tr>
        </thead>
        {groups.map(({ service, rows }) => (
          <tbody key={service._id} className="border-b border-border last:border-b-0">
            <tr>
              <th scope="rowgroup" colSpan={3} className="px-4 pt-3 pb-1 text-start font-medium [overflow-wrap:anywhere]">{service.name}</th>
            </tr>
            {rows.map((row) => {
              const isChanged = form.mine.includes(row.key);
              return (
                <tr key={row.key}>
                  <th scope="row" className="px-4 py-1 text-start font-normal text-muted-foreground">{row.option.durationMin} min</th>
                  <td className="px-2 py-1 text-end tabular-nums whitespace-nowrap">
                    {formatOptionPrice(row.option, (amount) => formatMoney(amount, service.currency))}
                    <span aria-hidden="true" className={isChanged ? "ms-2" : "invisible ms-2"}>→</span>
                  </td>
                  <td className="px-4 py-1">
                    {row.option.rangedPrice ? (
                      <span className="block text-xs text-muted-foreground">Price range: change it in the service.</span>
                    ) : (
                      <Input
                        inputMode="decimal"
                        autoComplete="off"
                        aria-label={`New price for ${row.label}`}
                        aria-invalid={invalid.includes(row) || undefined}
                        value={form.draft[row.key]}
                        onChange={(event) => type(row, event.target.value)}
                        className={isChanged ? "min-h-11 w-28 border-foreground font-medium tabular-nums lg:min-h-9" : "min-h-11 w-28 tabular-nums lg:min-h-9"}
                      />
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        ))}
      </table>
      <div className="sticky bottom-[var(--admin-tab-bar,0px)] flex flex-wrap items-center gap-2 border-t border-border bg-background px-4 py-3">
        <p className="min-w-0 flex-1 basis-48 text-xs text-muted-foreground" role="status">
          {error ? (
            <span className="text-destructive">{error}</span>
          ) : invalid.length ? (
            <span className="text-destructive">Enter a price of 0 or more, with at most 2 decimals, for {invalid.map((row) => row.label).join("; ")}.</span>
          ) : gone.length ? (
            <span className="text-destructive">Can’t be priced here any more: {gone.join("; ")}. What you typed there won’t be saved.</span>
          ) : dirty ? (
            `${changed.length} ${changed.length === 1 ? "price changes" : "prices change"}. Bookings already made keep their price.`
          ) : (
            notice || "Type over a price, then save them all together."
          )}
        </p>
        <Button type="button" size="sm" variant="ghost" className="min-h-11 lg:min-h-9" disabled={!(dirty || clashed.length || gone.length) || saving} onClick={reset}>
          Reset
        </Button>
        <Button type="submit" size="sm" className="min-h-11 lg:min-h-9" disabled={!dirty || clashed.length > 0 || invalid.length > 0 || saving}>
          {saving ? <Spinner className="text-current" /> : null}
          Save prices
        </Button>
      </div>
    </form>
  );
}
