import { ArrowLeftRight, Barcode, BookOpenCheck, CalendarOff, CalendarClock, Gauge, Link2, Mail, PackagePlus, Receipt, Scale, Sparkles, Ticket, TicketPercent, type LucideIcon } from "lucide-react";

/** The icon for a task; one a newer server adds before this page learns it gets the generic one. */
const TASK_ICONS: Record<string, LucideIcon> = {
  clear_duplicate_sku: Barcode,
  resume_waiting_email: Mail,
  create_coupon: TicketPercent,
  change_coupon: Ticket,
  record_ad_spend: Receipt,
  make_tracking_link: Link2,
  change_cost_method: Scale,
  request_stock: PackagePlus,
  set_reorder_point: Gauge,
  draft_transfer: ArrowLeftRight,
  teach_answer: BookOpenCheck,
  block_villa_dates: CalendarOff,
  record_time_off: CalendarClock,
};

export function TaskIcon({ kind, className }: { kind: string; className?: string }) {
  const Icon = TASK_ICONS[kind] ?? Sparkles;
  return <Icon aria-hidden className={className} />;
}
