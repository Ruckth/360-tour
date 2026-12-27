import type { ComponentType } from "react";
import { ArrowLeftRight, Barcode, BookOpenCheck, CalendarClock, CalendarOff, CalendarRange, Gauge, Link2, Mail, PackagePlus, Receipt, Scale, Ticket, TicketPercent, UserPlus, type LucideIcon } from "lucide-react";
import { ClearDuplicateSkuForm } from "./ClearDuplicateSkuForm";
import { CostMethodForm } from "./CostMethodForm";
import { ResumeEmailForm } from "./ResumeEmailForm";
import { ChangeCouponForm } from "./ChangeCouponForm";
import { CreateCouponForm } from "./CreateCouponForm";
import { RecordAdSpendForm } from "./RecordAdSpendForm";
import { TrackingLinkForm } from "./TrackingLinkForm";
import { DraftTransferForm, RequestStockForm, SetReorderPointForm } from "./StockTaskForms";
import { TeachAnswerForm } from "./TeachAnswerForm";
import { BlockDatesForm } from "./BlockDatesForm";
import { TimeOffForm } from "./TimeOffForm";
import { ChangeShiftForm } from "./ChangeShiftForm";
import { InviteTeammateForm } from "./InviteTeammateForm";

/**
 * A Tasks-menu form: fields for one task. It reports the request it would make (`null` while the fields are not
 * valid). Edit opens the same form with the card's own request in `initial`.
 */
export type TaskFormProps = {
  initial: unknown;
  onChange: (args: unknown) => void;
};

/**
 * The jobs this build knows, by task kind: one line each, with the form and the icon. Their words are under
 * `assistant.taskInfo` in messages/commerce. The server lists which tasks the person may use; a task with no form
 * here (a newer server) is not offered rather than offered broken.
 */
export const TASK_FORMS: Record<string, { Form: ComponentType<TaskFormProps>; Icon: LucideIcon }> = {
  clear_duplicate_sku: { Form: ClearDuplicateSkuForm, Icon: Barcode },
  resume_waiting_email: { Form: ResumeEmailForm, Icon: Mail },
  create_coupon: { Form: CreateCouponForm, Icon: TicketPercent },
  change_coupon: { Form: ChangeCouponForm, Icon: Ticket },
  record_ad_spend: { Form: RecordAdSpendForm, Icon: Receipt },
  make_tracking_link: { Form: TrackingLinkForm, Icon: Link2 },
  change_cost_method: { Form: CostMethodForm, Icon: Scale },
  request_stock: { Form: RequestStockForm, Icon: PackagePlus },
  set_reorder_point: { Form: SetReorderPointForm, Icon: Gauge },
  draft_transfer: { Form: DraftTransferForm, Icon: ArrowLeftRight },
  teach_answer: { Form: TeachAnswerForm, Icon: BookOpenCheck },
  block_villa_dates: { Form: BlockDatesForm, Icon: CalendarOff },
  record_time_off: { Form: TimeOffForm, Icon: CalendarClock },
  change_shift: { Form: ChangeShiftForm, Icon: CalendarRange },
  invite_teammate: { Form: InviteTeammateForm, Icon: UserPlus },
};
