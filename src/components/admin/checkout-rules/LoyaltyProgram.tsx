"use client";

import { api } from "convex/_generated/api";
import { loyaltyRuleError } from "convex/shared/loyalty";
import { useMutation, useQuery } from "convex/react";
import { useState, type FormEvent } from "react";
import { formatMoney } from "@/components/admin/labels";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { parseMoneyInput } from "@/lib/money-input";
import { errorText } from "@/lib/staff-bookings";

type Draft = { revision: number; enabled: boolean; points: string; baht: string };

export function LoyaltyProgram({ onSaved }: { onSaved: (message: string) => void }) {
  const data = useQuery(api.pos.loyalty.program, {});
  const setProgram = useMutation(api.pos.loyalty.setProgram);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const program = data?.program;
  const revision = program?.revision ?? 0;
  const stale = draft !== null && draft.revision !== revision;

  function edit() {
    setDraft({
      revision, enabled: program ? program.status === "on" : true,
      points: program ? String(program.rule.points) : "",
      baht: program ? String(program.rule.perAmount / 100) : "",
    });
    setError("");
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    if (!draft || !data?.canEdit || saving || stale) return;
    const rule = { points: Number(draft.points), perAmount: parseMoneyInput(draft.baht) };
    const problem = loyaltyRuleError(rule);
    if (problem) { setError(problem); return; }
    setError("");
    setSaving(true);
    try {
      await setProgram({ expectedRevision: draft.revision, status: draft.enabled ? "on" : "off", rule });
      setDraft(null);
      onSaved("Guest points programme saved.");
    } catch (cause) {
      setError(errorText(cause, "The points settings could not be saved."));
    } finally {
      setSaving(false);
    }
  }

  return <Card role="region" aria-labelledby="loyalty-program-title" className="grid gap-3 p-5 lg:p-6">
    <h3 id="loyalty-program-title" className="text-[15px] font-semibold">Guest points</h3>
    {!data ? <p role="status">Loading points settings…</p> : draft && data.canEdit ? (
      <form onSubmit={save} className="grid gap-3">
        <fieldset disabled={saving || stale} className="grid gap-3">
          <label className="flex min-h-11 items-center gap-2 text-sm">
            <input type="checkbox" checked={draft.enabled} onChange={e => setDraft({ ...draft, enabled: e.target.checked })} />
            Earn points on eligible paid stays and services
          </label>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="grid gap-1 text-sm">Points earned
              <Input inputMode="numeric" value={draft.points} onChange={e => setDraft({ ...draft, points: e.target.value })} />
            </label>
            <label className="grid gap-1 text-sm">For every full amount paid (฿)
              <Input inputMode="decimal" value={draft.baht} onChange={e => setDraft({ ...draft, baht: e.target.value })} />
            </label>
          </div>
        </fieldset>
        {stale ? <p role="status">These settings changed. <button type="button" className="underline" onClick={edit}>Load current settings</button></p> : null}
        {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
        <div className="flex flex-wrap gap-2">
          <Button type="submit" disabled={saving || stale || (!program && !draft.enabled)}>{saving ? "Saving…" : "Save points settings"}</Button>
          <Button type="button" variant="outline" disabled={saving} onClick={() => { setDraft(null); setError(""); }}>Cancel</Button>
        </div>
      </form>
    ) : (
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm">{program?.status === "on"
          ? `Guests earn ${program.rule.points} ${program.rule.points === 1 ? "point" : "points"} per ${formatMoney(program.rule.perAmount, "THB")} paid on eligible stays and services.`
          : "Points earning is off."}</p>
        {data.canEdit ? <Button type="button" variant="outline" onClick={edit}>{program ? "Edit points settings" : "Set up points"}</Button> : null}
      </div>
    )}
  </Card>;
}
