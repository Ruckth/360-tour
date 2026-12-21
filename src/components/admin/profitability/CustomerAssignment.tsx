import { useEffect, useId, useRef, useState } from 'react';
import { useMutation, useQuery } from 'convex/react';
import { api } from 'convex/_generated/api';
import type { Id } from 'convex/_generated/dataModel';
import type { FunctionReturnType } from 'convex/server';
import { Button } from '@/components/ui/button';
import { InfoTip } from '@/components/ui/info-tip';
import { Input } from '@/components/ui/input';
import Link from '@/platform/link';
import { canOpenCustomers } from '../admin-access';
import { useStaffAccess } from '../staff-access';
import { cn } from '@/lib/utils';
import { errorText } from '@/shared/format/errors';

type Suggestion = FunctionReturnType<typeof api.marketing.profitability.suggestCustomers>[number];
type Choice = { id: Id<'customers'>; name: string; phoneEnding: string; match?: Suggestion['match'] };

const MATCH_LABEL: Record<Suggestion['match'], string> = {
  current: 'Current',
  phone: 'Same phone',
  email: 'Same email',
  name: 'Same name',
  similar: 'Similar name',
};

/**
 * The profile chosen when the editor opens: the current customer when there is one; otherwise the
 * only profile with the guest's phone or email. Two such profiles, or a name alone, are for a person to pick.
 */
export function defaultCustomer(suggestions: readonly Pick<Suggestion, 'id' | 'match'>[] | undefined, expected: Id<'customers'> | null) {
  if (expected) return expected;
  const contact = (suggestions ?? []).filter((s) => s.match === 'phone' || s.match === 'email');
  return contact.length === 1 ? contact[0].id : null;
}

/**
 * Who received a visit, edited inside its record row: the current customer and the visit guest's likely
 * profiles first (same phone, email or name), a search for anyone else, then Confirm.
 */
export function CustomerAssignment({
  visit,
  expected,
  reference,
  onDirty,
  onSaving,
  done,
  close,
}: {
  visit: Id<'appointments'>;
  expected: Id<'customers'> | null;
  reference: string;
  onDirty: () => void;
  onSaving: (saving: boolean) => void;
  done: () => void;
  close: () => void;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    heading.current?.focus();
  }, []);
  const groupLabel = useId();
  const [name, setName] = useState('');
  // undefined: the best suggestion until someone picks; null: nobody picked.
  const [picked, setPicked] = useState<Id<'customers'> | null | undefined>(undefined);
  const [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  const suggestions = useQuery(api.marketing.profitability.suggestCustomers, { appointmentId: visit });
  const matches = useQuery(
    api.marketing.profitability.findCustomers,
    name.trim().length >= 2 ? { name } : 'skip',
  );
  const save = useMutation(api.marketing.profitability.identifyCustomer);
  const best = defaultCustomer(suggestions, expected);
  const customersPage = canOpenCustomers(useStaffAccess());
  const choices: Choice[] = [...(suggestions ?? [])];
  for (const match of matches ?? []) if (!choices.some((c) => c.id === match.id)) choices.push(match);
  const chosen = picked === undefined ? best : picked;
  // A pick from an earlier search that the new search no longer lists is no longer chosen.
  const selected = chosen && choices.some((c) => c.id === chosen) ? chosen : null;
  const searched = name.trim().length >= 2 && matches !== undefined;
  const nobody = suggestions !== undefined && choices.length === 0 && (searched || name.trim().length < 2);
  async function assign(customerId: Id<'customers'> | null) {
    setBusy(true);
    onSaving(true);
    setError('');
    try {
      await save({ appointmentId: visit, expected, customerId });
      done();
    } catch (err) {
      setError(errorText(err, 'Could not link the customer.'));
    } finally {
      setBusy(false);
      onSaving(false);
    }
  }
  return (
    <div className="grid gap-3 bg-muted/40 p-4" onChange={onDirty} data-slot="customer-assignment">
      <div className="flex flex-wrap items-center gap-x-1.5">
        <h4 ref={heading} tabIndex={-1} className="font-semibold focus-visible:outline-none">
          Identify customer for {reference}
        </h4>
        <InfoTip label="About identifying a customer">
          This correction applies on the delivery date and recalculates historical LTV and CAC. The visit history
          records who made the change.
        </InfoTip>
      </div>
      {suggestions === undefined ? (
        <p role="status" className="text-sm text-muted-foreground">Looking for matching profiles…</p>
      ) : choices.length > 0 ? (
        <div role="radiogroup" aria-labelledby={groupLabel} className="grid gap-1">
          <p id={groupLabel} className="text-xs font-medium text-muted-foreground">
            {suggestions.length ? 'Best match first' : 'Matching profiles'}
          </p>
          <ul className="grid divide-y divide-border overflow-hidden rounded-lg border border-border bg-card">
            {choices.map((choice) => (
              <li key={choice.id}>
                <label className={cn('flex min-h-11 cursor-pointer items-center gap-3 px-3 py-2 text-sm', selected === choice.id && 'bg-primary/5')}>
                  <input
                    type="radio"
                    name={'customer-' + visit}
                    className="size-4 shrink-0 accent-primary"
                    checked={selected === choice.id}
                    onChange={() => {
                      setPicked(choice.id);
                      onDirty();
                    }}
                  />
                  <span className="min-w-0 flex-1">
                    <span className="block font-medium wrap-anywhere">{choice.name}</span>
                    {choice.phoneEnding && <span className="block text-xs text-muted-foreground">Phone ends {choice.phoneEnding}</span>}
                  </span>
                  {choice.id === expected || choice.match === 'current' ? (
                    <span className="shrink-0 rounded-full bg-muted px-2 py-0.5 text-xs text-muted-foreground">Current</span>
                  ) : choice.match ? (
                    <span className={cn('shrink-0 rounded-full px-2 py-0.5 text-xs font-medium', choice.match === 'similar' ? 'bg-muted text-muted-foreground' : 'bg-emerald-50 text-emerald-700 dark:bg-emerald-400/15 dark:text-emerald-300')}>
                      {MATCH_LABEL[choice.match]}
                    </span>
                  ) : null}
                </label>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      <label className="grid max-w-sm gap-1 text-sm">
        {choices.length ? 'Someone else?' : 'Find customer'}
        <Input
          type="search"
          maxLength={100}
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="Name, at least two letters"
        />
      </label>
      {nobody && (
        <p className="text-sm">
          No matching profile.{' '}
          {customersPage ? (
            <Link href="/admin/customers" target="_blank" className="font-medium text-primary underline underline-offset-2">
              Add the profile in Customers
            </Link>
          ) : (
            'Add the profile in Customers'
          )}
          , then search here.
        </p>
      )}
      {error && (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <Button
          size="sm"
          disabled={!selected || selected === expected || busy}
          onClick={() => {
            void assign(selected);
          }}
        >
          Confirm customer
        </Button>
        {expected && (
          <Button
            size="sm"
            variant="outline"
            disabled={busy}
            onClick={() => {
              void assign(null);
            }}
          >
            Remove assignment
          </Button>
        )}
        <Button size="sm" variant="ghost" disabled={busy} onClick={close}>
          Close
        </Button>
      </div>
    </div>
  );
}
