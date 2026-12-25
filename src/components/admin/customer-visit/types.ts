import type { Paper as MoneyPaper } from "./money/model";
import type { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import type { CustomerPermission } from "convex/shared/customerPermissions";
import type { MessageLanguage } from "convex/shared/guestProfileOptions";
import type { FunctionReturnType } from "convex/server";
import type { ComponentType, ReactNode, RefObject } from "react";

/** What the parts of the customer visit page hand each other. Each folder has one owner (page/parts.tsx, page/cards.tsx). */

type VisitPageData = FunctionReturnType<typeof api.visits.visit.open>;
/** One visit as visits/visit:open answers it. */
export type VisitData = NonNullable<VisitPageData["visit"]>;

/** What every card gets. A card reads its own data and hides what the person may not see. */
export type VisitCardProps = {
  visit: VisitData;
  /** The kept profile; null while no customer is linked. */
  customerId: Id<"customers"> | null;
  /** This person's switches (visits/access:mine). Only for showing and hiding; the server checks each call. */
  permissions: readonly CustomerPermission[];
  /** The step whose body is on screen, which a card needn't repeat; absent = the visit's current step. */
  shownStepId?: string | null;
  /** "Opens as" from Settings; the card owns the names and falls back to its first view. */
  view?: string;
};
export type VisitCardComponent = ComponentType<VisitCardProps>;

/** A tab about one customer (Files, Money). `openDoc` is `?doc=`, the paper to show. */
export type CustomerTabProps = { customerId: Id<"customers">; permissions: readonly CustomerPermission[]; openDoc?: string };
/** A panel over the page: it can be closed, and works on one visit. */
export type VisitPanelProps = VisitCardProps & { onClose: () => void };
/** What FormFill reports after a save. */
export type FormSaved = {
  /** False: health answers were not stored, only that they were asked. */
  kept: boolean;
  /** The visit's revision now, for the next write on it. */
  visitRevision: number;
  /** Warnings a Yes opened. */
  warningIds: Id<"customerWarnings">[];
};
/**
 * One form for one visit: filled in on the page, in a panel, or handed to the customer. FormFill
 * reads the form and last answers itself, checks, saves (visits/answers) and reports back.
 *
 *   <FormFill visitKey={visit.key} booking={visit.booking} visitRevision={visit.revision} formKey="massageq"
 *     permissions={permissions} onDone={(answerId, { kept }) => close()} onCancel={close} />
 */
export type FormFillProps = {
  /** The visit's address (shared/visitKey) and its revision when the form opens; the customer comes from the visit. */
  visitKey: string; visitRevision: number; formKey: string;
  /** `visit.booking` of the page the form is on; without one, the form keeps what it opened with. */
  booking?: string;
  permissions: readonly CustomerPermission[];
  /** Saved; `answerId` is the row in visitFormAnswers. */
  onDone: (answerId: Id<"visitFormAnswers">, saved: FormSaved) => void; onCancel: () => void;
  /** The customer holds the device: no staff words, no answers from before, nothing but the form. */
  handedOver?: boolean;
  /** Who it was handed to. Once the visit is somebody else's, no question and no name shows (merged profiles are one person). */
  handedTo?: Id<"customers">;
  /** A handed-over form couldn't be saved: staff are told once the device is back. */
  onRefused?: () => void;
  /** The language a handed-over form opens in; the customer can change it. */
  language?: MessageLanguage;
  /**
   * Asked on the step itself: no title and no buttons, the step's main button saves through `handle`.
   */
  inline?: {
    handle: RefObject<InlineForm | null>;
    /**
     * Questions the step would otherwise ask a second time, by key: `extra` is a choice offered on top of the
     * form's own, and `onAnswers` is told what is picked now.
     */
    shared?: { extra: Readonly<Record<string, string | undefined>>; onAnswers: (answers: Record<string, string | undefined>) => void };
  };
};
/**
 * The form asked on a step. `complete` says whether every question is answered, without marking anything.
 * `ready` marks what is in the way and answers false. `save` answers null when refused, and says why in
 * the form. `partial` saves what is answered so far (not complete: asked again next time); 'nothing' means
 * no question is answered. `fresh`: these answers weren't stored by an earlier tap.
 */
export type InlineForm = {
  complete: () => boolean;
  ready: (partial?: boolean) => boolean;
  save: (partial?: boolean) => Promise<(FormSaved & { fresh: boolean }) | "nothing" | null>;
};
export type StepPanelProps = VisitPanelProps & { stepId: string };
export type ComparePanelProps = VisitPanelProps & { card: string };
/** `customerId` null: a paper of a sale nobody is named on. */
export type PaperViewProps = { customerId: Id<"customers"> | null; paper: { documentId: Id<"taxDocuments"> } | { snapshotId: Id<"receiptSnapshots"> }; onClose: () => void;
  /** What the page adds above and below the paper. */
  actions?: ReactNode; details?: ReactNode;
  /** The customer's other papers: where the last one went is the address offered first. */
  history?: readonly MoneyPaper[] };
/** Today's list and all customers; `children` is today's directory, for people without the new list. */
export type VisitListProps = { scope: "today" | "all"; children?: ReactNode };

/**
 * What the body of one step gets (steps/StepPanel picks it by `step.kind`). The write that saves the thing
 * also ticks the step on the server (finishSteps in visits/model), so there is nothing to tick from here:
 * call `onDone` once that save succeeded. The visit, its steps and its revision update by themselves.
 *
 *   export default function NoteStep({ visit, customerId, step, onDone, onCancel }: StepBodyProps) {
 *     const save = useMutation(api.visits.care.saveNote);
 *     // await save({ visit: visit.key, seen: { customerId, booking: visit.booking, revision: visit.revision }, operationKey, ... });
 *     // onDone();
 *   }
 */
export type StepBodyProps = {
  visit: VisitData;
  /** The kept profile; null while no customer is linked. Send it as `seen.customerId`. */
  customerId: Id<"customers"> | null;
  /** This person's switches, for showing and hiding only; the server checks each call. */
  permissions: readonly CustomerPermission[];
  /** The step being done, as visit:open answers it. */
  step: VisitData["steps"][number];
  onDone: () => void;
  onCancel: () => void;
};
