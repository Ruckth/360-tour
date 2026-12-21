import { Link2, Mail, Receipt, Sparkles, Ticket, TicketPercent, type LucideIcon } from "lucide-react";

/** The icon for a task; one a newer server adds before this page learns it gets the generic one. */
const TASK_ICONS: Record<string, LucideIcon> = {
  resume_waiting_email: Mail,
  create_coupon: TicketPercent,
  change_coupon: Ticket,
  record_ad_spend: Receipt,
  make_tracking_link: Link2,
};

export function TaskIcon({ kind, className }: { kind: string; className?: string }) {
  const Icon = TASK_ICONS[kind] ?? Sparkles;
  return <Icon aria-hidden className={className} />;
}
