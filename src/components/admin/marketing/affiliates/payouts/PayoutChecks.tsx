import { api } from "convex/_generated/api";
import { useMutation } from "convex/react";
import { AlertTriangle, Check, RotateCw } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Row } from "@/components/ui/layout/row";
import { ReasonField } from "@/components/ui/reason-field";
import { Spinner } from "@/components/ui/spinner";
import { formatDateTime } from "@/shared/format/dates";
import { errorText } from "@/shared/format/errors";
import type { PayoutRow, PayoutRun } from "./types";

const CONFIRM_CHIPS = ["Confirmed on LINE", "Called the partner", "Confirmed in person"] as const;

/** Pre-pay checks row: lists open checks and re-runs them on demand. */
export function ChecksRow({ run }: { run: PayoutRun }) {
  const recheck = useMutation(api.marketing.statements.recheck);
  const [open, setOpen] = useState(!run.ready);
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState("");
  const failing = run.checks.flatMap((check) => check.failing);
  const first = failing[0];
  async function again() {
    setChecking(true);
    setError("");
    try {
      await recheck({ period: run.periodTo });
    } catch (failure) {
      setError(errorText(failure, "Couldn't check again. Try again."));
    } finally {
      setChecking(false);
    }
  }
  const title = run.ready
    ? `All ${run.checks.length} checks passed`
    : failing.length === 1 && first ? `${first.name}: ${first.detail}` : `${failing.length} checks open`;
  const subtitle = run.ready
    ? `Statements${run.totals.certificates ? ` and ${run.totals.certificates} tax ${run.totals.certificates === 1 ? "certificate" : "certificates"}` : ""} are ready.`
    : run.checks.filter((check) => !check.ok).map((check) => check.title).join(" · ");
  return (
    <Row
      variant="card"
      tone={run.ready ? undefined : "warning"}
      open={open}
      onClick={() => setOpen((now) => !now)}
      leading={run.ready ? <Check className="size-4 text-emerald-600" aria-hidden="true" /> : <AlertTriangle className="size-4 text-amber-700" aria-hidden="true" />}
      title={title}
      subtitle={subtitle}
      trailing={run.ready ? undefined : (
        <Button size="sm" variant="outline" disabled={checking} onClick={() => void again()}>
          {checking ? <Spinner label="Checking…" className="text-current" /> : <RotateCw className="size-3.5" aria-hidden="true" />}Check again
        </Button>
      )}
      detail={
        <div className="grid gap-2 py-2.5 text-xs">
          <ul className="grid gap-1">
            {run.checks.map((check) => (
              <li key={check.key} className="grid gap-1">
                <span className="flex items-center gap-2">
                  {check.ok ? <Check className="size-3.5 shrink-0 text-emerald-600" aria-hidden="true" /> : <AlertTriangle className="size-3.5 shrink-0 text-amber-700" aria-hidden="true" />}
                  <span className={check.ok ? "text-muted-foreground" : "font-medium"}>{check.title}</span>
                  <span className="sr-only">{check.ok ? "passed" : "open"}</span>
                </span>
                {check.failing.length ? (
                  <ul className="grid gap-1 ps-5.5">
                    {check.failing.map((item) => (
                      <li key={item.statementId} className="grid gap-1">
                        <span className="text-muted-foreground"><span className="font-medium text-foreground">{item.name}</span> · {item.detail}</span>
                        {check.key === "changed" ? <ConfirmDetails row={run.rows.find((row) => row.statementId === item.statementId)} /> : null}
                      </li>
                    ))}
                  </ul>
                ) : null}
              </li>
            ))}
          </ul>
          {run.checkedAt ? <p className="text-muted-foreground">Checked {formatDateTime(run.checkedAt)}</p> : null}
          {error ? <p role="alert" className="text-destructive">{error}</p> : null}
        </div>
      }
    />
  );
}

/** Changed payout details: finance confirms them with the partner, and says how. */
function ConfirmDetails({ row }: { row: PayoutRow | undefined }) {
  const confirm = useMutation(api.marketing.statements.confirmDetails);
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  if (!row) return null;
  if (!open) return <div><Button size="sm" variant="outline" onClick={() => setOpen(true)}>Confirmed with partner…</Button></div>;
  async function save() {
    if (!row) return;
    setBusy(true);
    setError("");
    try {
      await confirm({ statementId: row.statementId, expectedRevision: row.revision, reason });
      setOpen(false);
    } catch (failure) {
      setError(errorText(failure, "Couldn't save. Try again."));
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="grid max-w-md gap-2">
      <ReasonField compact label={`How you confirmed ${row.name}'s details`} value={reason} onChange={setReason} chips={CONFIRM_CHIPS} maxLength={500} error={error || null} />
      <div className="flex gap-2">
        <Button size="sm" disabled={busy || !reason.trim()} onClick={() => void save()}>{busy ? <Spinner label="Saving…" className="text-current" /> : null}Confirm</Button>
        <Button size="sm" variant="ghost" onClick={() => setOpen(false)}>Cancel</Button>
      </div>
    </div>
  );
}
