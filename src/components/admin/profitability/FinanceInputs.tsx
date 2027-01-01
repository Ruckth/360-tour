import { useConfirm } from '../ConfirmDialog';
import { CopyCostsDialog } from './CopyCosts';
import { useImperativeHandle, useRef, useState, type FormEvent, type Ref } from 'react';
import { useMutation, useQuery } from 'convex/react';
import type { FunctionReturnType } from 'convex/server';
import { api } from 'convex/_generated/api';
import type { Id } from 'convex/_generated/dataModel';
import { isIsoDate } from 'convex/shared/dates';
import { Copy } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { InfoTip } from '@/components/ui/info-tip';
import { Input } from '@/components/ui/input';
import { SelectField } from '@/components/ui/select-field';
import { parseMoneyInput } from '@/lib/money-input';
import { errorText } from '@/shared/format/errors';
import { isoMonthShort } from '@/shared/format/dates';
import { shiftMonth } from 'convex/shared/calendar';

type Inputs = FunctionReturnType<typeof api.marketing.profitability.financeInputs>;
export function AmountField({ name, label, amount }: { name: string; label: string; amount?: number }) {
  return (
    <label className="grid gap-1 text-sm">
      {label} (฿)
      <Input
        name={name}
        required
        type="number"
        step="0.01"
        min="0"
        max="10000000"
        defaultValue={amount === undefined ? '' : amount / 100}
      />
    </label>
  );
}
const MONTH_AMOUNTS = [
  ['overhead', 'Operating overhead'],
  ['otherExpenses', 'Other expenses'],
  ['tax', 'Income tax'],
  ['otherIncome', 'Other income'],
] as const;
type MonthAmount = (typeof MONTH_AMOUNTS)[number][0];
/** A statement's campaign classes as the form's choices. */
function classesOf(statement: { campaignIds: string[]; excludedCampaignIds?: string[] } | null | undefined): Record<string, string> {
  return Object.fromEntries([
    ...(statement?.campaignIds ?? []).map((id) => [id, 'included']),
    ...(statement?.excludedCampaignIds ?? []).map((id) => [id, 'excluded']),
  ]);
}
export function amount(data: FormData, key: string) {
  const number = parseMoneyInput(String(data.get(key) ?? ''));
  if (!Number.isSafeInteger(number))
    throw new Error('Enter each amount in baht, including zero where applicable.');
  return number;
}
function FinanceForm({
  data,
  mode,
  serviceId,
  date,
  saved,
  unsaved,
  onDirty,
  onBusy,
}: {
  data: Inputs;
  mode: 'cost' | 'month';
  serviceId: Id<'services'> | null;
  date: string;
  saved: (message?: string) => void;
  unsaved: boolean;
  onDirty: (dirty: boolean) => void;
  onBusy: (busy: boolean) => void;
}) {
  const recordCosts = useMutation(api.marketing.profitability.recordCosts);
  const recordMonth = useMutation(api.marketing.profitability.recordMonth);
  const [initial] = useState(data);
  const [copying, setCopying] = useState(false);
  const [campaignSearch, setCampaignSearch] = useState('');
  // A month with no accounts yet starts from the last confirmed month's campaign classes.
  const source = initial.statement ?? initial.previousStatement;
  const [campaignChoices, setCampaignChoices] = useState<Record<string, string>>(() => classesOf(source));
  // "Copy last month" refills the four amounts, so the fields remount with its figures.
  const [copied, setCopied] = useState<{ times: number; amounts: Partial<Record<MonthAmount, number>> }>({ times: 0, amounts: {} });
  const previous = !initial.statement && mode === 'month' ? initial.previousStatement : null;
  const previousLabel = previous ? isoMonthShort(previous.month + '-01', 'en', { year: true }) : '';
  function copyPrevious() {
    if (!previous) return;
    setCopied((current) => ({ times: current.times + 1, amounts: previous }));
    setCampaignChoices(classesOf(previous));
    onDirty(true);
  }
  const included = initial.campaigns.filter((campaign) => campaignChoices[campaign.id] === 'included');
  const excluded = initial.campaigns.filter((campaign) => campaignChoices[campaign.id] === 'excluded');
  const [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (busy) return;
    const fields = new FormData(e.currentTarget);
    setBusy(true);
    onBusy(true);
    setError('');
    try {
      if (mode === 'cost' && serviceId)
        await recordCosts({
          from: date,
          reason: String(fields.get('reason') ?? ''),
          serviceId,
          expected: initial.schedule?._id ?? null,
          expectedNextFrom: initial.nextScheduleFrom,
          staff: amount(fields, 'staff'),
          materials: amount(fields, 'materials'),
          tools: amount(fields, 'tools'),
        });
      else if (mode === 'month')
        await recordMonth({
          month: date.slice(0, 7),
          expected: initial.statement?._id ?? null,
          overhead: amount(fields, 'overhead'),
          otherExpenses: amount(fields, 'otherExpenses'),
          tax: amount(fields, 'tax'),
          otherIncome: amount(fields, 'otherIncome'),
          campaignIds: included.map((c) => c.id),
          excludedCampaignIds: excluded.map((c) => c.id),
          reason: String(fields.get('reason') ?? ''),
        });
      else return;
      saved();
    } catch (err) {
      setError(errorText(err, 'Could not save the finance entry.'));
    } finally {
      setBusy(false);
      onBusy(false);
    }
  }
  const costSource = mode === 'cost' && serviceId ? initial.schedule : null;
  return (
    <>
    <form
      onChange={(event) => {
        if (event.target instanceof HTMLInputElement && event.target.type === 'search') return;
        onDirty(true);
      }}
      className="grid gap-4"
      onSubmit={(e) => {
        void submit(e);
      }}
    >
      {mode === 'cost' ? (
        <>
          <p className="text-sm text-muted-foreground">
            Standard cost per delivered service. Historical entries are estimates based on the schedule
            effective on the delivery day.
          </p>
          <div className="grid gap-3 sm:grid-cols-3">
            {(['staff', 'materials', 'tools'] as const).map((key) => (
              <AmountField
                key={key}
                name={key}
                label={key[0].toUpperCase() + key.slice(1)}
                amount={initial.schedule?.[key]}
              />
            ))}
          </div>
          <p className="text-sm text-muted-foreground">
            {initial.schedule
              ? 'Schedule in effect from ' +
                initial.schedule.from +
                ' · recorded by ' +
                initial.schedule.actor
              : 'No schedule is in effect on this day.'}
          </p>
          <p className="text-sm text-muted-foreground">
            This entry applies from {date}
            {initial.nextScheduleFrom
              ? ' until the next schedule takes effect on ' + initial.nextScheduleFrom
              : ' onward'}
            .
          </p>
        </>
      ) : (
        <>
          <p className="flex flex-wrap items-center gap-x-1.5 text-sm text-muted-foreground">
            The month’s totals for the service business.
            <InfoTip label="About monthly accounts">
              Exclude direct service costs and the campaign spend selected below. Partial months use a daily share.
            </InfoTip>
          </p>
          {previous && (
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <Button type="button" size="sm" variant="ghost" className="-ms-2 hover:bg-muted" onClick={copyPrevious}>
                <Copy aria-hidden="true" size={15} />
                {previous.month === shiftMonth(date.slice(0, 7), -1) ? 'Copy last month' : 'Copy ' + previousLabel}
              </Button>
              <p role="status" className="text-xs text-muted-foreground">
                {copied.times ? 'Copied from ' + previousLabel + '. Check the figures, then confirm.' : ''}
              </p>
            </div>
          )}
          <div className="grid gap-3 sm:grid-cols-2">
            {MONTH_AMOUNTS.map(([key, label]) => (
              <AmountField
                key={key + copied.times}
                name={key}
                label={label}
                amount={copied.amounts[key] ?? initial.statement?.[key]}
              />
            ))}
          </div>
          <fieldset>
            <legend className="mb-2 font-medium">Service acquisition campaigns</legend>
            <p className="flex flex-wrap items-center gap-x-1.5 text-sm text-muted-foreground">
              {!initial.statement && initial.previousStatement
                ? 'Classes start from ' + isoMonthShort(initial.previousStatement.month + '-01', 'en', { year: true }) + '.'
                : 'Classify each campaign’s spend for this month.'}
              <InfoTip label="About campaign classes">
                Spending awaiting classification holds CAC and net profit open. Service acquisition counts toward CAC;
                outside the service business is left out.
              </InfoTip>
            </p>
            <label className="mt-3 grid max-w-sm gap-1 text-sm">
              Search campaigns
              <Input
                type="search"
                value={campaignSearch}
                onChange={(event) => setCampaignSearch(event.target.value)}
              />
            </label>
            <p className="mt-2 text-sm" role="status">
              {included.length} selected for service acquisition · {excluded.length} outside the service
              business
            </p>
            {included.length > 0 && (
              <details className="mt-2 text-sm">
                <summary>Selected campaigns</summary>
                <ul className="ml-5 list-disc">
                  {included.map((campaign) => (
                    <li key={campaign.id}>{campaign.name}</li>
                  ))}
                </ul>
              </details>
            )}
            <div className="mt-2 grid gap-3 sm:grid-cols-2">
              {initial.campaigns
                .filter((campaign) =>
                  campaign.name.toLowerCase().includes(campaignSearch.trim().toLowerCase()),
                )
                .map((c) => (
                  <label key={c.id} className="grid gap-1">
                    {c.name}
                    <SelectField
                      value={campaignChoices[c.id] ?? ''}
                      onValueChange={chosen =>
                        setCampaignChoices({
                          ...campaignChoices,
                          [c.id]: chosen,
                        })
                      }
                      options={[
                        { value: "", label: "Unclassified" },
                        { value: "included", label: "Service acquisition" },
                        { value: "excluded", label: "Outside service business" },
                      ]}
                    />
                  </label>
                ))}
            </div>
          </fieldset>
          <label className="flex items-start gap-2 text-sm">
            <input type="checkbox" name="confirmedStatement" required className="mt-1" />I have included all
            service expenses, other income and acquisition spend for this month.
          </label>
        </>
      )}
      {(mode === 'month' ? initial.statement : initial.schedule)?.reason && (
        <p className="text-sm text-muted-foreground">
          Last entry note · {(mode === 'month' ? initial.statement : initial.schedule)?.reason}
        </p>
      )}
      <label className="grid gap-1 text-sm">
        Entry note
        <Input
          name="reason"
          maxLength={300}
          required={Boolean(mode === 'month' ? initial.statement : initial.schedule)}
          placeholder="Required when revising an entry"
        />
      </label>
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <Button type="submit" disabled={busy || (mode === 'cost' && !serviceId)}>
          {busy ? 'Saving…' : mode === 'cost' ? 'Save cost schedule' : 'Confirm monthly accounts'}
        </Button>
        {costSource && (
          <Button type="button" variant="ghost" className="min-h-11" disabled={busy || unsaved} onClick={() => setCopying(true)}>
            <Copy aria-hidden="true" size={15} />
            Copy to other services
          </Button>
        )}
        {costSource && unsaved && <p className="text-xs text-muted-foreground">Save these costs before copying them.</p>}
      </div>
    </form>
    {copying && costSource && (
      <CopyCostsDialog
        source={{ ...costSource, name: initial.services.find((s) => s.id === costSource.serviceId)?.name ?? 'This service' }}
        date={date}
        onClose={() => setCopying(false)}
        onCopied={(message) => {
          setCopying(false);
          saved(message);
        }}
      />
    )}
    </>
  );
}

export type FinanceInputsHandle = {
  changeContext: (change: () => void) => Promise<void>;
};

export function FinanceInputs({
  ref,
  initialDate,
  initialMode,
  onSave,
  onClose,
}: {
  ref?: Ref<FinanceInputsHandle>;
  initialDate: string;
  initialMode: 'cost' | 'month';
  onSave: () => void;
  onClose?: () => void;
}) {
  const confirm = useConfirm();
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const confirming = useRef(false);
  async function changeContext(change: () => void) {
    if (saving || confirming.current) return;
    confirming.current = true;
    try {
      if (
        dirty &&
        !(await confirm({
          title: 'Discard unsaved finance inputs?',
          description: 'Your edits to this entry will be lost.',
          cancelLabel: 'Keep editing',
          confirmLabel: 'Discard changes',
          destructive: true,
        }))
      )
        return;
      setDirty(false);
      setMessage('');
      change();
    } finally {
      confirming.current = false;
    }
  }
  useImperativeHandle(ref, () => ({ changeContext }));
  const [mode, setMode] = useState(initialMode);
  const [date, setDate] = useState(initialDate);
  const [id, setId] = useState<Id<'services'> | null>(null);
  const [revision, setRevision] = useState(0),
    [message, setMessage] = useState('');
  const valid = isIsoDate(date);
  const data = useQuery(
    api.marketing.profitability.financeInputs,
    valid
      ? {
          month: date.slice(0, 7),
          from: date,
          ...(id ? { serviceId: id } : {}),
        }
      : 'skip',
  );
  return (
    <div className="grid gap-4 p-4 sm:p-6">
      <div className="flex flex-wrap items-end gap-3">
        <label className="grid gap-1 text-xs">
          Finance entry
          <SelectField
            className="w-auto"
            value={mode}
            onValueChange={chosen => {
              const next = chosen === 'month' ? 'month' : 'cost';
              void changeContext(() => setMode(next));
            }}
            options={[{ value: "cost", label: "Service cost schedule" }, { value: "month", label: "Monthly accounts" }]}
          />
        </label>
        <label className="grid gap-1 text-xs">
          {mode === 'cost' ? 'Effective from' : 'Accounting month'}
          <Input
            className="w-auto"
            type={mode === 'cost' ? 'date' : 'month'}
            value={mode === 'cost' ? date : date.slice(0, 7)}
            onChange={(e) => {
              const next = mode === 'cost' ? e.target.value : e.target.value + '-01';
              e.target.value = mode === 'cost' ? date : date.slice(0, 7);
              void changeContext(() => setDate(next));
            }}
          />
        </label>
        {mode === 'cost' && (
          <label className="grid max-w-full gap-1 text-xs">
            Service
            <SelectField
              className="w-auto max-w-full"
              value={id ?? ''}
              onValueChange={chosen => {
                const next = (chosen as Id<'services'>) || null;
                void changeContext(() => setId(next));
              }}
              options={[{ value: "", label: "Choose a service" }, ...(data?.services ?? []).map(s => ({ value: s.id, label: s.name }))]}
            />
          </label>
        )}
      </div>
      {onClose && (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="w-fit -ms-2 hover:bg-muted"
          disabled={saving}
          onClick={() => void changeContext(onClose)}
        >
          Close finance inputs
        </Button>
      )}
      {message && (
        <p role="status" className="text-sm font-medium">
          {message}
        </p>
      )}
      {!valid ? (
        <p>Choose a valid date.</p>
      ) : !data ? (
        <p role="status">Loading finance entries…</p>
      ) : (
        (mode === 'month' || id) && (
          <FinanceForm
            key={[mode, id, date, revision].join('|')}
            data={data}
            mode={mode}
            serviceId={id}
            date={date}
            unsaved={dirty}
            onDirty={setDirty}
            onBusy={setSaving}
            saved={(message = 'Finance entry saved.') => {
              setDirty(false);
              setMessage(message);
              setRevision((v) => v + 1);
              onSave();
            }}
          />
        )
      )}
    </div>
  );
}
