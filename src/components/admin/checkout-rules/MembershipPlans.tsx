"use client";

import { useMutation, useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { MEMBERSHIP_CATEGORIES, MEMBERSHIP_CATEGORY_LABELS, PLAN_MONTHS_MAX, type MembershipCategory } from "convex/shared/membership";
import { Check } from "lucide-react";
import { useId, useState, type FormEvent } from "react";
import { SkeletonRows } from "@/components/admin/admin-bulk";
import { StatusBadge } from "@/components/admin/StatusBadge";
import { formatMoney } from "@/components/admin/labels";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { parseMoneyInput } from "@/lib/money-input";
import { errorText } from "@/lib/staff-bookings";

type Draft = { name: string; price: string; months: string; percent: string; categories: MembershipCategory[] };
const EMPTY: Draft = { name: "", price: "", months: "12", percent: "10", categories: ["services"] };

/** The form's plan, or a problem to show. Whole months and whole percents, as the server checks. */
export function readPlanDraft(draft: Draft) {
  const price = parseMoneyInput(draft.price);
  const durationMonths = Number(draft.months);
  const percent = Number(draft.percent);
  if (!draft.name.trim()) return { problem: "Enter a plan name." } as const;
  if (!(price > 0)) return { problem: "Enter the price in baht." } as const;
  if (!Number.isInteger(durationMonths) || durationMonths < 1 || durationMonths > PLAN_MONTHS_MAX) return { problem: `Enter 1–${PLAN_MONTHS_MAX} months.` } as const;
  if (!Number.isInteger(percent) || percent < 1 || percent > 90) return { problem: "Enter a whole-number discount of 1–90%." } as const;
  if (!draft.categories.length) return { problem: "Choose at least one category." } as const;
  return { plan: { name: draft.name.trim(), price, durationMonths, discountPercent: percent * 100, categories: draft.categories } } as const;
}

/**
 * Settings › Checkout rules: paid membership plans (Customers Phase 4d). Owners add and stop
 * selling plans; managers read them. A plan's price, months and discount are fixed once created, so
 * memberships sold keep the terms they were sold with. Selling needs the Memberships switch.
 */
export function MembershipPlans({ onSaved }: { onSaved: (message: string) => void }) {
  const data = useQuery(api.pos.memberships.listPlans, {});
  const create = useMutation(api.pos.memberships.createPlan);
  const archive = useMutation(api.pos.memberships.setPlanArchived);
  const id = useId();
  const [draft, setDraft] = useState<Draft | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!draft) return;
    const read = readPlanDraft(draft);
    if ("problem" in read) return setError(read.problem ?? "");
    setPending(true);
    setError("");
    try {
      await create(read.plan);
      setDraft(null);
      onSaved(`${read.plan.name} plan added.`);
    } catch (err) {
      setError(errorText(err, "Couldn't add this plan. Try again."));
    } finally {
      setPending(false);
    }
  }

  async function toggle(planId: Id<"membershipPlans">, name: string, archived: boolean) {
    try {
      await archive({ planId, archived });
      onSaved(archived ? `${name} is no longer sold.` : `${name} is sold again.`);
    } catch (err) {
      onSaved(errorText(err, "Couldn't change this plan. Try again."));
    }
  }

  return (
    <Card role="region" aria-labelledby={`${id}-title`} className="grid gap-4 p-5 lg:p-6" data-testid="membership-plans">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 id={`${id}-title`} className="text-[15px] font-semibold">Membership plans</h3>
          <p className="mt-1 text-pretty text-[13px] leading-5 text-muted-foreground">
            A paid plan gives its member a percent off the chosen categories at Checkout until it ends. One per guest, no auto-renew. Sold at Checkout once Memberships is switched on.
          </p>
        </div>
        {data?.canEdit && !draft ? <Button variant="outline" className="min-h-11" onClick={() => { setDraft(EMPTY); setError(""); }}>Add plan</Button> : null}
      </header>
      {draft ? (
        <form onSubmit={submit} className="grid gap-3 rounded-lg border border-border p-4" aria-label="New plan">
          <div className="grid gap-3 md:grid-cols-2">
            <div className="grid gap-1"><Label htmlFor={`${id}-name`}>Name</Label><Input className="min-h-11 min-w-0" id={`${id}-name`} value={draft.name} maxLength={60} onChange={(e) => setDraft({ ...draft, name: e.target.value })} /></div>
            <div className="grid gap-1"><Label htmlFor={`${id}-price`}>Price (฿)</Label><Input className="min-h-11 min-w-0" id={`${id}-price`} inputMode="decimal" value={draft.price} onChange={(e) => setDraft({ ...draft, price: e.target.value })} /></div>
            <div className="grid gap-1"><Label htmlFor={`${id}-months`}>Months</Label><Input className="min-h-11 min-w-0" id={`${id}-months`} inputMode="numeric" value={draft.months} onChange={(e) => setDraft({ ...draft, months: e.target.value })} /></div>
            <div className="grid gap-1"><Label htmlFor={`${id}-percent`}>Discount (%)</Label><Input className="min-h-11 min-w-0" id={`${id}-percent`} inputMode="numeric" value={draft.percent} onChange={(e) => setDraft({ ...draft, percent: e.target.value })} /></div>
          </div>
          <fieldset className="grid gap-2">
            <legend className="text-sm font-medium">Discount covers</legend>
            <div className="flex flex-wrap gap-4">
              {MEMBERSHIP_CATEGORIES.map((category) => (
                <label key={category} className="relative flex min-h-11 min-w-11 cursor-pointer items-center gap-2 rounded-md px-1 text-sm has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring has-[:focus-visible]:ring-offset-2">
                  <input type="checkbox" className="peer absolute inset-0 size-full cursor-pointer opacity-0" checked={draft.categories.includes(category)}
                    onChange={(e) => setDraft({ ...draft, categories: e.target.checked ? [...draft.categories, category] : draft.categories.filter((item) => item !== category) })} />
                  <span aria-hidden className="grid size-4 place-items-center rounded border border-input bg-background text-transparent peer-checked:border-primary peer-checked:bg-primary peer-checked:text-primary-foreground">
                    <Check className="size-3" />
                  </span>
                  {MEMBERSHIP_CATEGORY_LABELS[category]}
                </label>
              ))}
            </div>
            <p className="text-xs text-muted-foreground">Stays, rooms, packages, vouchers, credit and fees never get a member price.</p>
          </fieldset>
          <p className="text-xs text-muted-foreground">Price, months and discount can&apos;t be changed later: stop selling the plan and add another.</p>
          {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
          <div className="flex flex-wrap gap-2">
            <Button type="submit" className="min-h-11" disabled={pending}>{pending ? "Adding…" : "Add plan"}</Button>
            <Button type="button" variant="ghost" className="min-h-11" disabled={pending} onClick={() => setDraft(null)}>Cancel</Button>
          </div>
        </form>
      ) : null}
      {data === undefined ? <SkeletonRows label="Loading plans" rows={2} /> : data.plans.length === 0 ? (
        <p className="text-sm text-muted-foreground">No plans yet.</p>
      ) : (
        <ul className="-mx-5 -mb-5 divide-y divide-border border-t border-border lg:-mx-6 lg:-mb-6">
          {data.plans.map((plan) => (
            <li key={plan._id} className="flex flex-wrap items-center justify-between gap-3 px-5 py-3.5 lg:px-6" data-testid={`plan-${plan._id}`}>
              <div className="min-w-0">
                <p className="flex flex-wrap items-center gap-2 text-sm font-semibold">
                  {plan.name}
                  {plan.archived ? <StatusBadge tone="muted" label="Not sold" /> : null}
                </p>
                <p className="text-xs text-muted-foreground">{formatMoney(plan.price)} · {plan.durationMonths} month{plan.durationMonths === 1 ? "" : "s"} · {plan.benefit}</p>
              </div>
              {data.canEdit ? (
                <Button variant="outline" size="sm" className="min-h-11" onClick={() => void toggle(plan._id, plan.name, !plan.archived)}>
                  {plan.archived ? "Sell again" : "Stop selling"}
                </Button>
              ) : null}
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}
