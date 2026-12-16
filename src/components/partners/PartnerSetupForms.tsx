import { api } from "convex/_generated/api";
import { useMutation } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import {
  cleanPayoutMethod, cleanTaxDetails, THAI_BANKS,
  type PartnerDetailsField, type PartnerPayee, type PartnerPayoutMethod,
} from "convex/shared/partnerPayout";
import { useId, useState, type FormEvent, type InputHTMLAttributes, type ReactNode } from "react";
import { useLocale, useTranslations } from "use-intl";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { FieldLabel } from "@/components/ui/label";
import { SelectField } from "@/components/ui/select-field";
import { Textarea } from "@/components/ui/textarea";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { errorText } from "@/shared/format/errors";

/**
 * The payout account and tax details a partner adds from the first-visit checklist.
 * The same rules as the server run first, so a mistake shows beside its field in the partner's language.
 * Saved numbers come back masked only, so editing asks for the full number again.
 */

export type PartnerMe = FunctionReturnType<typeof api.marketing.partnerProfiles.me>;
type MethodKind = PartnerPayoutMethod["kind"];
export const METHOD_KINDS: readonly MethodKind[] = ["promptpay", "bank", "wise"];
export const PAYEES: readonly PartnerPayee[] = ["individual", "company", "nonresident"];

function TextField({ name, label, value, onChange, invalid, multiline, ...props }: {
  name: PartnerDetailsField;
  label: string;
  value: string;
  onChange: (value: string) => void;
  invalid: PartnerDetailsField | null;
  multiline?: boolean;
} & Omit<InputHTMLAttributes<HTMLInputElement>, "name" | "value" | "onChange">) {
  const t = useTranslations("Partners.shell.setup");
  const id = useId();
  const wrong = invalid === name;
  const shared = {
    id, name, value,
    "aria-invalid": wrong || undefined,
    "aria-describedby": wrong ? `${id}-error` : undefined,
  };
  return (
    <div className="grid gap-1.5">
      <FieldLabel htmlFor={id}>{label}</FieldLabel>
      {multiline
        ? <Textarea {...shared} rows={3} onChange={(event) => onChange(event.target.value)} />
        : <Input {...shared} {...props} onChange={(event) => onChange(event.target.value)} />}
      {wrong ? <p id={`${id}-error`} className="text-xs text-destructive">{t(`invalid.${name}`)}</p> : null}
    </div>
  );
}

function FormFrame({ onSubmit, pending, error, children }: {
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  pending: boolean;
  error: string | null;
  children: ReactNode;
}) {
  const t = useTranslations("Partners.shell.setup");
  return (
    <form className="grid gap-3 pb-1 pt-2" noValidate onSubmit={onSubmit}>
      {children}
      {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
      <Button type="submit" size="sm" className="justify-self-start" disabled={pending}>
        {pending ? t("saving") : t("save")}
      </Button>
    </form>
  );
}

/** Saves one call at a time and reports a refusal in its own words (or a plain fallback). */
function useSave<A>(save: (args: A) => Promise<unknown>, onDone: () => void) {
  const fallback = useTranslations("Partners.shell")("reasons.error");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function run(args: A) {
    setPending(true);
    setError(null);
    try {
      await save(args);
      onDone();
    } catch (err) {
      setError(errorText(err, fallback));
    } finally {
      setPending(false);
    }
  }
  return { pending, error, run };
}

export function PayoutForm({ current, onDone, methods = METHOD_KINDS, kind: start }: {
  current: PartnerMe["payout"];
  onDone: () => void;
  /** The methods the programme allows (`payouts.methods`); all three by default. */
  methods?: readonly MethodKind[];
  /** The method the form opens on (Settings › Payout account). */
  kind?: MethodKind;
}) {
  const t = useTranslations("Partners.shell.setup");
  const locale = useLocale();
  const bankId = useId();
  const save = useSave(useMutation(api.marketing.partnerProfiles.setPayout), onDone);
  const [kind, setKind] = useState<MethodKind>(start ?? (current && methods.includes(current.kind) ? current.kind : methods[0] ?? "promptpay"));
  const [id, setId] = useState("");
  const [bank, setBank] = useState(current?.kind === "bank" ? current.bank : "");
  const [accountNo, setAccountNo] = useState("");
  const [accountName, setAccountName] = useState(current?.kind === "bank" ? current.accountName : "");
  const [email, setEmail] = useState("");
  const [invalid, setInvalid] = useState<PartnerDetailsField | null>(null);
  const banks = THAI_BANKS.map((option) => ({
    value: option.code,
    label: `${locale === "th" ? option.th : option.en} (${option.short})`,
  }));

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const method: PartnerPayoutMethod = kind === "promptpay" ? { kind, id }
      : kind === "bank" ? { kind, bank, accountNo, accountName } : { kind, email };
    const cleaned = cleanPayoutMethod(method);
    setInvalid("problem" in cleaned ? cleaned.field : null);
    if (!("problem" in cleaned)) void save.run({ method: cleaned.method });
  }

  return (
    <FormFrame onSubmit={submit} pending={save.pending} error={save.error}>
      <ToggleGroup variant="segmented" tone="subtle" sizing="fit" aria-label={t("method")} value={kind}
        onValueChange={(next) => { setKind(next); setInvalid(null); }}>
        {METHOD_KINDS.filter((option) => methods.includes(option)).map((option) => <ToggleGroupItem key={option} value={option}>{t(`methods.${option}`)}</ToggleGroupItem>)}
      </ToggleGroup>
      {kind === "promptpay" ? (
        <TextField name="id" label={t("promptpayId")} value={id} onChange={setId} invalid={invalid} inputMode="numeric" autoComplete="off" />
      ) : kind === "bank" ? (
        <>
          <div className="grid gap-1.5">
            <FieldLabel htmlFor={bankId}>{t("bank")}</FieldLabel>
            <SelectField id={bankId} value={bank} onValueChange={setBank} options={banks}
              aria-invalid={invalid === "bank" || undefined} />
            {invalid === "bank" ? <p className="text-xs text-destructive">{t("invalid.bank")}</p> : null}
          </div>
          <TextField name="accountNo" label={t("accountNo")} value={accountNo} onChange={setAccountNo} invalid={invalid} inputMode="numeric" autoComplete="off" />
          <TextField name="accountName" label={t("accountName")} value={accountName} onChange={setAccountName} invalid={invalid} autoComplete="name" />
        </>
      ) : (
        <TextField name="email" label={t("wiseEmail")} value={email} onChange={setEmail} invalid={invalid} type="email" autoComplete="email" />
      )}
    </FormFrame>
  );
}

export function TaxForm({ current, onDone, payee: start }: {
  current: PartnerMe["tax"];
  onDone: () => void;
  /** The payee type the form opens on (Settings › Payee type). */
  payee?: PartnerPayee;
}) {
  const t = useTranslations("Partners.shell.setup");
  const save = useSave(useMutation(api.marketing.partnerProfiles.setTax), onDone);
  const [payee, setPayee] = useState<PartnerPayee>(start ?? current?.payee ?? "individual");
  const [legalName, setLegalName] = useState(current?.legalName ?? "");
  const [taxId, setTaxId] = useState("");
  const [taxBranch, setTaxBranch] = useState(current?.taxBranch ?? "");
  const [address, setAddress] = useState(current?.address ?? "");
  const [invalid, setInvalid] = useState<PartnerDetailsField | null>(null);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const input = {
      payee, legalName,
      ...(taxId.trim() ? { taxId } : {}),
      ...(payee === "company" && taxBranch.trim() ? { taxBranch } : {}),
      ...(address.trim() ? { address } : {}),
    };
    const cleaned = cleanTaxDetails(input);
    setInvalid("problem" in cleaned ? cleaned.field : null);
    if (!("problem" in cleaned)) void save.run(input);
  }

  return (
    <FormFrame onSubmit={submit} pending={save.pending} error={save.error}>
      <ToggleGroup variant="segmented" tone="subtle" sizing="fit" aria-label={t("payee")} value={payee}
        onValueChange={(next) => { setPayee(next); setInvalid(null); }}>
        {PAYEES.map((option) => <ToggleGroupItem key={option} value={option}>{t(`payees.${option}`)}</ToggleGroupItem>)}
      </ToggleGroup>
      <TextField name="legalName" label={t("legalName")} value={legalName} onChange={setLegalName} invalid={invalid} autoComplete="name" />
      <TextField name="taxId" label={payee === "nonresident" ? t("taxIdOptional") : t("taxId")} value={taxId} onChange={setTaxId}
        invalid={invalid} inputMode="numeric" autoComplete="off" placeholder={current?.taxId ?? undefined} />
      {payee === "company" ? (
        <TextField name="taxBranch" label={t("taxBranch")} value={taxBranch} onChange={setTaxBranch} invalid={invalid} inputMode="numeric" placeholder="00000" />
      ) : null}
      <TextField name="address" label={t("address")} value={address} onChange={setAddress} invalid={invalid} multiline />
    </FormFrame>
  );
}
