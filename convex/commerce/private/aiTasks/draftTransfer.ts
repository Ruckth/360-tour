import { v } from 'convex/values';
import { defineStaffTask, refuseChangedSince, writeOptions } from '../../../concierge/aiTaskContract';
import { checkTransferCancel, checkTransferTask } from '../stockTasks';
import { closeStockTransfer, createTransferDraft, transferReference } from '../stockTransfers';
import { BRANCH_PARAMETER, choiceRow, closedRedo, ITEM_PARAMETER, row, STOCK_TASK_FLAGS, undoTargetOf, units, UNITS_PARAMETER } from './stockParts';

/**
 * Ask AI task: draft a transfer of one item to another branch, by the Transfers screen's own write and the requester
 * role at the sending branch. Undo cancels the draft while nobody has changed or sent it. A draft moves no stock:
 * sending stays on the Transfers screen.
 */
const args = v.object({
  branch_id: v.id('branches'), destination_id: v.id('branches'), variant_id: v.id('productVariants'), quantity: v.number(),
  note: v.optional(v.string()),
});

const input = (request: typeof args.type) => ({
  originId: request.branch_id, destinationId: request.destination_id, variantId: request.variant_id, quantity: request.quantity,
  ...(request.note ? { note: request.note } : {}),
});

export const draftTransfer = defineStaffTask({
  kind: 'draft_transfer',
  op: 'create',
  capability: 'checkout',
  // Ask AI is for owners, and on top of that needs the requester role at the sending branch.
  ownerOnly: true,
  impact: 'normal',
  annotations: STOCK_TASK_FLAGS,
  offeredToAi: false,
  description: 'Draft a transfer of one stock item from a branch to another. Nothing leaves stock until someone sends it.',
  args,
  toolParameters: {
    type: 'object',
    properties: {
      branch_id: BRANCH_PARAMETER, destination_id: BRANCH_PARAMETER, variant_id: ITEM_PARAMETER, quantity: UNITS_PARAMETER,
      note: { type: 'string', description: 'A note on the transfer.' },
    },
    required: ['branch_id', 'destination_id', 'variant_id', 'quantity'],
    additionalProperties: false,
  },
  readTools: [],
  async preview(ctx, actor, request) {
    const checked = await checkTransferTask(ctx, actor, input(request));
    return {
      rows: [
        row('transferFrom', checked.originName), row('transferTo', checked.destinationName), row('stockItem', checked.item),
        units('transferUnits', checked.quantity), ...(checked.note ? [row('requestNote', checked.note)] : []),
        choiceRow('transferState', 'draftNotSent'),
      ],
      expect: { item: checked.item, to: checked.destinationName },
    };
  },
  async run(ctx, actor, request, _expect, { changeId }) {
    const { originId, destinationId, variantId, quantity, note } = input(request);
    const transferId = await createTransferDraft(ctx, actor, {
      originId, destinationId, note, lines: [{ variantId, quantity }], requestId: writeOptions(changeId).clientKey,
    });
    return {
      result: { rows: [row('transferDraft', transferReference(transferId)), choiceRow('transferState', 'draftNotSent')] },
      undo: { type: 'fields', targets: [{ table: 'stockTransfers', id: transferId, revisionAfter: 0, before: {} }] },
    };
  },
  reverse: {
    async preview(ctx, actor, stored) {
      const target = undoTargetOf(stored, 'stockTransfers');
      const draft = await checkTransferCancel(ctx, actor, target.id, target.revisionAfter);
      if (!draft) refuseChangedSince();
      return {
        rows: [row('transferFrom', draft.originName), row('transferDraft', transferReference(target.id)), choiceRow('transferState', 'cancelled')],
        expect: { revision: target.revisionAfter },
        irreversible: true,
      };
    },
    async run(ctx, actor, stored, _expect, { changeId }) {
      const target = undoTargetOf(stored, 'stockTransfers');
      await closeStockTransfer(ctx, actor, target.id, writeOptions(changeId).clientKey, 'cancel');
      return { result: { rows: [choiceRow('transferState', 'cancelled')] }, undo: closedRedo(stored) };
    },
  },
});
