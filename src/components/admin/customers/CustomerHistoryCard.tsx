import type { Id } from "convex/_generated/dataModel";
import { useState } from "react";
import { SegmentedTabs } from "@/components/ui/segmented-tabs";
import { CustomerTimeline } from "./CustomerTimeline";
import { CustomerTransactions } from "./CustomerTransactions";
import { useCustomerLens } from "./use-customer-lens";

type View = "transactions" | "activity";
const VIEWS = [{ value: "transactions", label: "Transactions" }, { value: "activity", label: "Activity" }] as const;

/**
 * The profile's history card (Customers redesign PR 4, until PR 5 moves it into tabs): Transactions
 * first, with amounts when the lens shows money, or Activity (profile changes, stay links and chats).
 */
export function CustomerHistoryCard({ customerId, className, id }: { customerId: Id<"customers">; className?: string; id?: string }) {
  const { lens } = useCustomerLens();
  const [view, setView] = useState<View>("transactions");
  const toolbar = <SegmentedTabs variant="pill" label="History view" tabs={VIEWS} value={view} onValueChange={setView} />;
  return view === "transactions"
    ? <CustomerTransactions id={id} className={className} customerId={customerId} money={Boolean(lens?.money)} toolbar={toolbar} />
    : <CustomerTimeline id={id} className={className} customerId={customerId} only="activity" title="Activity" toolbar={toolbar} />;
}
