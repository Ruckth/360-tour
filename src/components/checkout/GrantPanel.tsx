import { useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import type { FunctionReturnType } from "convex/server";
import { ArrowRight } from "lucide-react";
import { useId, useState } from "react";
import { useForReach } from "@/components/admin/customers/use-for-today";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Spinner } from "@/components/ui/spinner";
import { sessionsExtended } from "convex/shared/commerce/returns";
import { lastUsableAt } from "convex/shared/commerce/validity";
import { PACKAGE_SALE } from "convex/shared/commerce/vouchers";
import { resortMidnight } from "convex/shared/time";
import { ConsentField } from "./ConsentField";
import { EditFrame, endOf, LastDayField, type EditInput, type EditReason, type EditResult } from "./BenefitEdit";
import { useCommerceCopy } from "./commerce-copy";
import { GuestPicker, type PickedGuest } from "./GuestPicker";
import { SessionDots } from "./SessionDots";

type Sold = NonNullable<FunctionReturnType<typeof api.pos.packages.detail>>;
type Kind = Sold["edits"][number]["kind"];

const EDITS: Record<Kind, { label: string; reason: EditReason; help?: string }> = {
  extend: { label: "edits.extend", reason: "guestRequest" },
  transfer: { label: "edits.passOn", reason: "guestRequest", help: "packages.passOnWarning" },
  pause: { label: "edits.pause", reason: "healthPause", help: "edits.pauseHelp" },
  resume: { label: "edits.resume", reason: "guestRequest" },
  addGoodwill: { label: "edits.goodwillSessions", reason: "serviceRecovery", help: "edits.goodwillHelp" },
  removeGoodwill: { label: "edits.removeGoodwill", reason: "staffMistake" },
  narrowServices: { label: "edits.narrowServices", reason: "guestRequest" },
  shorten: { label: "edits.shortenDate", reason: "guestRequest" },
};
const STATE = { active: "statusActive", paused: "statusPaused", expired: "statusExpired", usedUp: "statusUsedUp", held: "statusHeld" } as const satisfies Record<Sold["state"], string>;

/** One sold package's sessions: whose they are, what is left, until when, and the changes this person may make. */
export default function GrantPanel({ grantId }: { grantId: Id<"sessionGrants"> }) {
  const { t, date, money } = useCommerceCopy();
  const sold = useQuery(api.pos.packages.detail, useForReach({ grantId }));
  const [editing, setEditing] = useState<Kind | null>(null);
  const [notice, setNotice] = useState("");

  if (sold === undefined) return <Spinner label={t("packages.loading")} />;
  if (sold === null) return <p className="text-sm text-muted-foreground">{t("packages.unavailable")}</p>;
  const edit = editing && sold.edits.find((item) => item.kind === editing);
  const left = sold.paid + sold.goodwill;
  const facts = [
    [sold.services.map((service) => service.name).join(", "), sold.durationMins?.map((minutes) => t("packages.minutes", { count: minutes })).join(", ")].filter(Boolean).join(" · "),
    sold.guest ? t("vouchers.forName", { name: sold.guest.name }) : null,
    sold.branchName ? t("vouchers.useAt", { branch: sold.branchName }) : null,
    t("vouchers.soldOn", { date: date(sold.soldAt) }),
    sold.passedOnAt === null ? null : t("packages.passedOn", { date: date(sold.passedOnAt) }),
    // Sessions paid for and left when the package ended.
    sold.state === "expired" && sold.paid ? t(sold.keepsValue ? "packages.endedKept" : "packages.endedLost") : null,
  ].filter((fact) => fact !== null);
  return (
    <section aria-label={sold.name} className="grid gap-3" data-testid="package-panel">
      <div className="grid gap-2 rounded-xl bg-muted/50 p-4">
        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
          <p className="font-sans text-2xl font-semibold tabular-nums">{t("packages.left", { count: left })}</p>
          <Badge variant={sold.state === "active" ? "secondary" : "outline"}>{t(`vouchers.${STATE[sold.state]}`)}</Badge>
        </div>
        <SessionDots sessions={sold} end={t("vouchers.validUntil", { date: date(lastUsableAt(endOf(sold))) })} />
        {sold.refund?.amount ? <p className="text-sm font-medium" data-testid="money-back">{t("packages.moneyNow", { amount: money(sold.refund.amount), count: sold.refund.sessions })}</p> : null}
        <ul className="grid gap-0.5 text-sm text-muted-foreground [overflow-wrap:anywhere]">{facts.map((fact) => <li key={fact}>{fact}</li>)}</ul>
      </div>
      {notice ? <p role="status" className="text-sm font-medium">{notice}</p> : null}
      {edit ? (
        <GrantEdit key={edit.kind} sold={sold} edit={edit} onClose={() => setEditing(null)} onDone={(result) => { setEditing(null); setNotice(t(result === "sent" ? "edits.sentToManager" : "edits.applied")); }} />
      ) : sold.edits.length ? (
        <div className="flex flex-wrap gap-2">
          {sold.edits.map(({ kind }) => (
            <Button key={kind} type="button" variant="ghost" className="h-11" onClick={() => { setEditing(kind); setNotice(""); }}>{t(EDITS[kind].label)}</Button>
          ))}
        </div>
      ) : null}
    </section>
  );
}

function GrantEdit({ sold, edit, onClose, onDone }: { sold: Sold; edit: Sold["edits"][number]; onClose: () => void; onDone: (result: EditResult) => void }) {
  const { t } = useCommerceCopy();
  const id = useId();
  const { kind } = edit;
  const [day, setDay] = useState("");
  const [count, setCount] = useState("1");
  const [consent, setConsent] = useState("");
  const [search, setSearch] = useState("");
  const [guest, setGuest] = useState<PickedGuest | null>(null);
  const [services, setServices] = useState(() => new Set(sold.services.map((service) => service.serviceId)));
  const goodwill = kind === "addGoodwill" || kind === "removeGoodwill";
  const agreed = consent.trim(), sessions = Number(count);
  const most = kind === "removeGoodwill" ? sold.goodwill : PACKAGE_SALE.maxUnits;
  const input: EditInput | null = kind === "extend" ? (day ? { lastDay: day } : null)
    : kind === "shorten" ? (day && agreed ? { lastDay: day, consent: agreed } : null)
    : goodwill ? (Number.isSafeInteger(sessions) && sessions > 0 && sessions <= most ? { sessions } : null)
    : kind === "transfer" ? (guest && agreed ? { customerId: guest.customerId, consent: agreed } : null)
    : kind === "narrowServices" ? (agreed && services.size && services.size < sold.services.length ? { serviceIds: [...services], consent: agreed } : null) : {};
  const consented = kind === "shorten" || kind === "transfer" || kind === "narrowServices";
  const left = sold.paid + sold.goodwill;

  return (
    <EditFrame target={{ targetType: "grant", targetId: sold.grantId }} revision={sold.revision} kind={kind} route={edit.route} input={input} title={t(EDITS[kind].label)} help={EDITS[kind].help && t(EDITS[kind].help)}
      reason={EDITS[kind].reason} testId="package-edit" onClose={onClose} onDone={onDone}>
      {(saving) => (
        <>
          {kind === "extend" && sold.state === "expired" && sold.paid && !sold.keepsValue ? <p className="text-sm text-muted-foreground">{t("packages.backAsGoodwill", { count: sold.paid })}</p> : null}
          {kind === "extend" || kind === "shorten" ? <LastDayField kind={kind} value={day} onChange={setDay} benefit={sold} maxDays={PACKAGE_SALE.maxDays} disabled={saving} /> : null}
          {kind === "extend" ? <AfterExtending sold={sold} day={day} /> : null}
          {goodwill ? (
            <div className="grid gap-1.5">
              <Label htmlFor={`${id}-count`}>{t("packages.sessions")}</Label>
              <Input id={`${id}-count`} className="h-11 max-w-28 font-sans tabular-nums" autoFocus autoComplete="off" inputMode="numeric" maxLength={3} disabled={saving} value={count} onChange={(event) => setCount(event.target.value.replace(/\D/g, ""))} />
            </div>
          ) : null}
          {kind === "transfer" ? (
            <>
              <ul className="grid gap-0.5 text-sm" data-testid="pass-on-moves">
                <li>{t("packages.passOnMoves", { count: left })}</li>
                {sold.together.map((row, index) => <li key={index}>{t("packages.passOnAlso", { count: row.left, service: row.services.join(", ") })}</li>)}
                {sold.voucherInside ? <li>{t("packages.voucherStays")}</li> : null}
              </ul>
              <PassedOn sold={sold} />
              <GuestPicker label={t("packages.passOnTo")} hint={t("packages.guestHint")} name={search} onName={setSearch} guest={guest} onGuest={setGuest} disabled={saving} />
            </>
          ) : null}
          {kind === "narrowServices" ? (
            <fieldset className="grid gap-1" disabled={saving}>
              <legend className="mb-1 text-sm font-medium">{t("packages.servicesKept")}</legend>
              {sold.services.map((service) => (
                <label key={service.serviceId} className="flex min-h-11 items-center gap-3 text-sm">
                  <input type="checkbox" className="size-5 shrink-0 accent-foreground" checked={services.has(service.serviceId)} onChange={(event) => {
                    const next = new Set(services);
                    if (event.target.checked) next.add(service.serviceId);
                    else next.delete(service.serviceId);
                    setServices(next);
                  }} />
                  <span className="min-w-0 [overflow-wrap:anywhere]">{service.name}</span>
                </label>
              ))}
            </fieldset>
          ) : null}
          {consented ? <ConsentField value={consent} onChange={setConsent} disabled={saving} /> : null}
        </>
      )}
    </EditFrame>
  );
}

/** The sessions and the last day after Extend, and whether money can still go back: the rule the change itself follows. */
function AfterExtending({ sold, day }: { sold: Sold; day: string }) {
  const { t, date, money } = useCommerceCopy();
  const next = sessionsExtended({ paid: sold.paid, goodwill: sold.goodwill, ended: sold.state === "expired", keepsValue: sold.keepsValue });
  return (
    <div className="grid gap-2" data-testid="after-extending">
      <p className="text-sm font-medium">{t("packages.afterThis")}</p>
      <SessionDots sessions={{ used: sold.used, returned: sold.returned, ...next }} end={day ? t("vouchers.validUntil", { date: date(resortMidnight(day)) }) : undefined} />
      {!sold.refund?.amount ? null : next.paid
        ? <p className="text-sm">{t("packages.moneyStill", { amount: money(sold.refund.amount) })}</p>
        : <p className="rounded-lg bg-amber-50 p-3 text-sm font-medium text-amber-800 dark:bg-amber-400/10 dark:text-amber-300">{t("packages.moneyEnds", { amount: money(sold.refund.amount) })}</p>}
    </div>
  );
}

/** Which sessions stay in this guest's history and which the new guest gets, the package's other ones included, and the money that can still go back. */
function PassedOn({ sold }: { sold: Sold }) {
  const { t, money } = useCommerceCopy();
  const moving = [{ services: sold.services.map((service) => service.name), paid: sold.paid, goodwill: sold.goodwill, refund: sold.refund }, ...sold.together];
  const back = moving.reduce((sum, row) => sum + (row.refund?.amount ?? 0), 0);
  return (
    <div className="grid gap-3" data-testid="pass-on-drawn">
      {sold.used + sold.returned ? (
        <div className="grid gap-1.5">
          <p className="text-sm font-medium">{t("packages.stays")}</p>
          <SessionDots sessions={{ used: sold.used, returned: sold.returned }} testId="sessions-stay" />
        </div>
      ) : null}
      {moving.map(({ services, paid, goodwill }, index) => (
        <div key={index} className="grid gap-1.5">
          <p className="flex items-center gap-1.5 text-sm font-medium"><ArrowRight aria-hidden className="size-4 shrink-0" /><span className="min-w-0 [overflow-wrap:anywhere]">{[t("packages.moves"), ...(moving.length > 1 ? [services.join(", ")] : [])].join(" · ")}</span></p>
          <SessionDots sessions={{ paid, goodwill }} testId="sessions-move" />
        </div>
      ))}
      {back ? <p className="text-sm">{t("packages.moneyStill", { amount: money(back) })}</p> : null}
    </div>
  );
}
