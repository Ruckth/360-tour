import { useState, type FormEvent } from 'react';
import { useMutation, useQuery } from 'convex/react';
import { api } from 'convex/_generated/api';
import type { Id } from 'convex/_generated/dataModel';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { formatMoney } from '@/shared/format';
import { errorText } from '@/shared/format/errors';

type Costs = { staff: number; materials: number; tools: number };
const inBaht = ({ staff, materials, tools }: Costs) => [staff, materials, tools].map((amount) => formatMoney(amount)).join(' · ');

/** Gives other services the saved costs of one, from the same day. Each shows what it has before anything is copied. */
export function CopyCostsDialog({ source, date, onClose, onCopied }: {
  source: Costs & { serviceId: Id<'services'>; _id: Id<'serviceCostSchedules'>; name: string };
  date: string;
  onClose: () => void;
  onCopied: (message: string) => void;
}) {
  const rows = useQuery(api.marketing.profitability.costsToCopyOver, { from: date });
  const copy = useMutation(api.marketing.profitability.copyCosts);
  // What each chosen service had when it was ticked: a save over anything newer is refused.
  const [chosen, setChosen] = useState<ReadonlyMap<Id<'services'>, { expected: Id<'serviceCostSchedules'> | null; expectedNextFrom: string | null }>>(new Map());
  const [note, setNote] = useState(`Copied from ${source.name}`.slice(0, 300));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const others = rows?.filter((row) => row.id !== source.serviceId) ?? [];
  const seen = (row: (typeof others)[number]) => ({ expected: row.schedule?._id ?? null, expectedNextFrom: row.nextFrom });
  const all = others.length > 0 && others.every((row) => chosen.has(row.id));

  function tick(row: (typeof others)[number], on: boolean) {
    setError('');
    setChosen((current) => {
      const next = new Map(current);
      if (on) next.set(row.id, seen(row));
      else next.delete(row.id);
      return next;
    });
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy || !chosen.size) return;
    setBusy(true);
    setError('');
    try {
      const { copied } = await copy({
        sourceId: source.serviceId,
        from: date,
        expected: source._id,
        reason: note,
        targets: [...chosen].map(([serviceId, was]) => ({ serviceId, ...was })),
      });
      onCopied(copied === 1 ? `Copied ${source.name}’s costs to 1 service.` : `Copied ${source.name}’s costs to ${copied} services.`);
    } catch (err) {
      setError(errorText(err, 'Could not copy the costs.'));
      // The list now shows what is there; ticking again is the look at it.
      setChosen(new Map());
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open onOpenChange={(open) => { if (!open && !busy) onClose(); }}>
      <DialogContent className="flex max-h-[90dvh] flex-col overflow-hidden sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Copy to other services</DialogTitle>
          <DialogDescription>
            {source.name}: staff {formatMoney(source.staff)}, materials {formatMoney(source.materials)}, tools {formatMoney(source.tools)}. Applies from {date}.
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={(event) => { void submit(event); }} className="flex min-h-0 min-w-0 flex-col gap-3">
          {!rows ? (
            <p role="status" className="text-sm text-muted-foreground">Loading services…</p>
          ) : !others.length ? (
            <p className="text-sm text-muted-foreground">There is no other active service.</p>
          ) : (
            <>
              <div className="flex items-center justify-between gap-3 border-b border-border">
                <label className="flex min-h-11 items-center gap-3 text-sm font-medium">
                  <input type="checkbox" className="size-4 accent-foreground" checked={all} onChange={(event) => setChosen(new Map(event.target.checked ? others.map((row) => [row.id, seen(row)]) : []))} />
                  All
                </label>
                <span className="text-xs text-muted-foreground">Now: staff · materials · tools</span>
              </div>
              <ul className="-mx-1 min-h-0 overflow-y-auto px-1">
                {others.map((row) => (
                  <li key={row.id}>
                    <label className="flex min-h-11 items-center gap-3 py-1 text-sm">
                      <input type="checkbox" className="size-4 shrink-0 accent-foreground" checked={chosen.has(row.id)} onChange={(event) => tick(row, event.target.checked)} />
                      <span className="flex min-w-0 flex-1 flex-wrap items-baseline justify-between gap-x-3">
                        <span className="min-w-0 [overflow-wrap:anywhere]">{row.name}</span>
                        <span className="text-muted-foreground tabular-nums">
                          {row.schedule ? inBaht(row.schedule) : 'No costs yet'}
                          {row.nextFrom ? ` · until ${row.nextFrom}` : ''}
                        </span>
                      </span>
                    </label>
                  </li>
                ))}
              </ul>
              <label className="grid gap-1 text-sm">
                Entry note
                <Input value={note} maxLength={300} required onChange={(event) => setNote(event.target.value)} />
              </label>
            </>
          )}
          {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
          <DialogFooter className="shrink-0 flex-row justify-end border-t border-border pt-3">
            <Button type="button" variant="ghost" className="min-h-11" disabled={busy} onClick={onClose}>Cancel</Button>
            <Button type="submit" className="min-h-11" disabled={busy || !chosen.size}>
              {busy ? 'Copying…' : chosen.size === 1 ? 'Copy to 1 service' : chosen.size ? `Copy to ${chosen.size} services` : 'Copy'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
