import type { ComponentType } from "react";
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

/**
 * A Tasks-menu form: fields for one task. It reports the request it would make (`null` while the fields are not
 * valid). Edit opens the same form with the card's own request in `initial`.
 */
export type TaskFormProps = {
  initial: unknown;
  onChange: (args: unknown) => void;
};

/**
 * The forms this build knows, by task kind. The server lists which tasks the person may use; a task with no form
 * here (a newer server) is not offered rather than offered broken.
 */
export const TASK_FORMS: Record<string, { Form: ComponentType<TaskFormProps> }> = {
  clear_duplicate_sku: { Form: ClearDuplicateSkuForm },
  resume_waiting_email: { Form: ResumeEmailForm },
  create_coupon: { Form: CreateCouponForm },
  change_coupon: { Form: ChangeCouponForm },
  record_ad_spend: { Form: RecordAdSpendForm },
  make_tracking_link: { Form: TrackingLinkForm },
  change_cost_method: { Form: CostMethodForm },
  request_stock: { Form: RequestStockForm },
  set_reorder_point: { Form: SetReorderPointForm },
  draft_transfer: { Form: DraftTransferForm },
  teach_answer: { Form: TeachAnswerForm },
  block_villa_dates: { Form: BlockDatesForm },
  record_time_off: { Form: TimeOffForm },
};
