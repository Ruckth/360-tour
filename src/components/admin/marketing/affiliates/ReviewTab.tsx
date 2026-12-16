import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { useMutation, useQuery } from "convex/react";
import type { CreditRow } from "convex/shared/marketingAffiliateTypes";
import { useState } from "react";
import { Label } from "@/components/ui/label";
import { SelectField } from "@/components/ui/select-field";
import { usePageSearchParams } from "@/platform/navigation";
import { CreditList, CreditReview } from "../AffiliatesView";
import { useMarketingAccess } from "../MarketingAccess";

/**
 * Today's referral credit list and review, unchanged; `?partner=` picks the partner.
 * PR5 replaces this file.
 */
export function ReviewTab() {
  const { capabilities } = useMarketingAccess();
  const requestedPartner = usePageSearchParams().get("partner");
  const [selection, setSelection] = useState<{ requested: string | null; id: string }>();
  const [state, setState] = useState(capabilities.reviewCredits ? "pending" : "all");
  const [opened, setOpened] = useState<CreditRow | null>(null);
  const partners = useQuery(api.marketing.affiliates.listAffiliates, {});
  const selected = selection?.requested === requestedPartner ? selection.id : requestedPartner;
  const partner = partners?.rows.find((row) => row._id === selected)?._id ?? "all";
  const credits = useQuery(api.marketing.affiliates.listCredits, {
    affiliateId: partner === "all" ? undefined : (partner as Id<"marketingAffiliates">),
    state: state === "all" ? undefined : (state as CreditRow["state"]),
  });
  const detail = useQuery(api.marketing.affiliates.getCredit, opened ? { creditId: opened._id } : "skip");
  const review = useMutation(api.marketing.commands.reviewCredit.reviewCredit);
  const refresh = useMutation(api.marketing.commands.refreshCredit.refreshCredit);
  const partnerFilter = (
    <div className="grid gap-1.5">
      <Label htmlFor="affiliate-filter">Referral partner</Label>
      <SelectField
        id="affiliate-filter"
        value={partner}
        onValueChange={(id) => setSelection({ requested: requestedPartner, id })}
        options={[{ value: "all", label: "All partners" }, ...(partners?.rows ?? []).map((p) => ({ value: p._id, label: p.name }))]}
      />
    </div>
  );
  return (
    <div className="mx-auto grid w-full min-w-0 max-w-7xl gap-5 px-4 py-4 sm:px-6">
      <CreditList
        partnerFilter={partnerFilter}
        credits={credits?.rows}
        partial={credits?.partial ?? false}
        partnerName={partners?.rows.find((row) => row._id === partner)?.name ?? "All partners"}
        state={state}
        onState={setState}
        onOpen={setOpened}
      />
      {opened && (
        <CreditReview
          key={opened._id}
          detail={detail}
          canReview={capabilities.reviewCredits}
          onReview={review}
          onRefresh={(creditId) => refresh({ creditId })}
          onClose={() => setOpened(null)}
        />
      )}
    </div>
  );
}
