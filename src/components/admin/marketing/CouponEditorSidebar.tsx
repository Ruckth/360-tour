import { Archive, Pause, Play, Send } from "lucide-react";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { personLabel } from "../person-label";
import { StatusBadge } from "../StatusBadge";
import { SideCard, SlugChip, UsageBar } from "./MarketingBits";
import type { couponRulesFrom } from "./coupon-form";
import { formatDateRange, formatMoney } from "@/shared/format";
import {
  COUPON_STATE,
  LINK_STATUS,
  benefitLabel,
  couponRulesLine,
  scopeLabel,
  usageWithHeld,
  type couponState,
} from "./marketing-format";
import { staffDateTime } from "@/shared/format/dates";
import type { CouponDetail, CouponStatus } from "./types";

const STATUS_ACTIONS: Record<CouponStatus, { status: CouponStatus; label: string; icon: typeof Send; destructive?: boolean }[]> = {
  draft: [
    { status: "active", label: "Publish", icon: Send },
    { status: "archived", label: "Archive", icon: Archive, destructive: true },
  ],
  active: [
    { status: "paused", label: "Pause", icon: Pause },
    { status: "archived", label: "Archive", icon: Archive, destructive: true },
  ],
  paused: [
    { status: "active", label: "Resume", icon: Play },
    { status: "archived", label: "Archive", icon: Archive, destructive: true },
  ],
  archived: [],
};

export function CouponSummaryCard({
  id,
  rules,
  code,
  state,
  detail,
  villaName,
  branchCount = 0,
}: {
  id: string;
  rules: ReturnType<typeof couponRulesFrom>;
  code: string;
  state: ReturnType<typeof couponState> | null;
  detail?: CouponDetail;
  villaName: (slug: string) => string;
  branchCount?: number;
}) {
  return (
    <Card role="region" aria-labelledby={`${id}-summary`}>
      <header className="flex items-center gap-2 px-5 pt-5 sm:px-6 sm:pt-6">
        <h3 id={`${id}-summary`} className="flex-1 text-base font-semibold text-foreground">
          Summary
        </h3>
        {state ? <StatusBadge {...COUPON_STATE[state]} /> : <StatusBadge tone="neutral" label="Not saved" />}
      </header>
      <div className="grid gap-3 p-5 sm:p-6">
        <div>
          <p className="money text-[28px] leading-tight font-semibold tracking-tight">{benefitLabel(rules.benefit)}</p>
          {code ? <p className="mt-2 break-all font-mono text-sm font-semibold tracking-wide text-muted-foreground">{code}</p> : null}
          {rules.benefit.kind === "percent" && rules.maxSaving ? <p className="money mt-1 text-[13px] text-muted-foreground">Up to {formatMoney(rules.maxSaving)}</p> : null}
        </div>
        <dl className="divide-y divide-border border-t border-border text-sm">
          {(
            [
              ["Applies to", `${scopeLabel(rules.scope, rules.propertySlugs, villaName, rules.eligibleKinds)}${branchCount ? ` · ${branchCount} ${branchCount === 1 ? "branch" : "branches"}` : ""}`],
              ["Booking", formatDateRange(rules.bookFrom, rules.bookTo)],
              ["Stay", formatDateRange(rules.stayFrom, rules.stayTo)],
              ["Rules", couponRulesLine(rules, { includeDates: false })],
            ] as const
          ).map(([term, value]) => (
            <div key={term} className="grid grid-cols-[5rem_minmax(0,1fr)] gap-3 py-2">
              <dt className="text-muted-foreground">{term}</dt>
              <dd className="min-w-0 break-words text-foreground">{value}</dd>
            </div>
          ))}
        </dl>
        {detail ? (
          <div className="grid gap-3 border-t border-border pt-3">
            <div className="grid gap-1.5">
              <div className="flex items-baseline justify-between gap-2 text-xs">
                <span className="text-muted-foreground">Uses</span>
                <span className="tabular-nums text-foreground">{usageWithHeld(detail.used, detail.held ?? 0, detail.rules.usageLimit)}</span>
              </div>
              <UsageBar used={detail.used + (detail.held ?? 0)} limit={detail.rules.usageLimit} label="Uses, including held" />
              {detail.held ? (
                <p className="text-xs text-muted-foreground">
                  {detail.used.toLocaleString("en-US")} paid · {detail.held.toLocaleString("en-US")} held by unpaid bookings, back if they expire
                </p>
              ) : null}
            </div>
            <div className="grid gap-1.5">
              <div className="flex items-baseline justify-between gap-2 text-xs">
                <span className="text-muted-foreground">Discount given</span>
                <span className="tabular-nums text-foreground">
                  {formatMoney(detail.discountGranted)}
                  {detail.rules.discountBudget !== undefined ? ` / ${formatMoney(detail.rules.discountBudget)}` : " · no budget"}
                </span>
              </div>
              <UsageBar used={detail.discountGranted + (detail.heldDiscount ?? 0)} limit={detail.rules.discountBudget} label="Discount budget used, including held" />
              {detail.heldDiscount ? <p className="text-xs text-muted-foreground">Plus {formatMoney(detail.heldDiscount)} held by unpaid bookings</p> : null}
            </div>
          </div>
        ) : null}
      </div>
    </Card>
  );
}

export function CouponStatusCard({
  id,
  detail,
  dirty,
  statusBusy,
  onChangeStatus,
}: {
  id: string;
  detail: CouponDetail;
  dirty: boolean;
  statusBusy: boolean;
  onChangeStatus: (status: CouponStatus) => void;
}) {
  const actions = STATUS_ACTIONS[detail.status];
  if (!actions.length) return null;
  return (
    <SideCard
      id={`${id}-status`}
      title="Status"
      description={detail.status === "draft" ? "Guests can’t use a draft yet" : detail.status === "paused" ? "Quotes ignore it until you resume" : "Guests can use it within its dates and limits"}
    >
      <div className="flex flex-wrap gap-2 p-4">
        {actions.map(({ status, label, icon: Icon, destructive }) => (
          <Button
            key={status}
            type="button"
            size="sm"
            variant={status === "active" && detail.status === "draft" && !dirty ? "default" : "outline"}
            disabled={statusBusy}
            className={cn("flex-1", destructive && "text-destructive")}
            onClick={() => onChangeStatus(status)}
          >
            <Icon aria-hidden className="size-4" />
            {label}
          </Button>
        ))}
      </div>
    </SideCard>
  );
}

export function CouponVersionsCard({ id, detail }: { id: string; detail: CouponDetail }) {
  return (
    <SideCard id={`${id}-versions`} title="Versions" description="A rule change adds a version; old ones never change">
      <ol className="grid gap-2 p-4">
        {[...detail.versions]
          .sort((a, b) => b.version - a.version)
          .map((version) => (
            <li key={version._id} className="grid gap-1 rounded-lg border border-border px-3 py-2 text-sm">
              <div className="flex flex-wrap items-center gap-2">
                <span className="rounded-md border border-border px-1.5 py-0.5 font-mono text-xs font-semibold text-muted-foreground">v{version.version}</span>
                <span className="min-w-0 flex-1 font-medium text-foreground">{benefitLabel(version.benefit)}</span>
                {version.version === detail.currentVersion ? <StatusBadge tone="success" label="Current" /> : null}
              </div>
              <p className="text-xs text-muted-foreground">{couponRulesLine(version)}</p>
              <p className="text-xs text-muted-foreground">
                {staffDateTime(version.createdAt)} · {personLabel(version.createdByEmail)}
              </p>
            </li>
          ))}
      </ol>
    </SideCard>
  );
}

export function CouponLinksCard({ id, detail, canQr }: { id: string; detail: CouponDetail; canQr: boolean }) {
  return (
    <SideCard id={`${id}-links`} title="Links that suggest it">
      {detail.links.length ? (
        <ul className="divide-y divide-border">
          {detail.links.map((link) => (
            <li key={link._id} className="flex items-center gap-3 px-4 py-2.5 text-sm">
              <SlugChip path={link.shortUrlPath} />
              <span className="min-w-0 flex-1 truncate text-foreground">{link.name}</span>
              <StatusBadge {...LINK_STATUS[link.status]} />
            </li>
          ))}
        </ul>
      ) : (
        <p className="p-4 text-sm text-muted-foreground">None yet{canQr ? " · QR card makes one" : ""}</p>
      )}
    </SideCard>
  );
}
