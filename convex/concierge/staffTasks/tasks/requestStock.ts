import { v } from 'convex/values';
import { checkRequestTakeBack, checkStockRequest, sendStockRequest, takeBackStockRequest } from '../../../commerce/model';
import type { CardRow } from '../../../shared/staffTasks';
import { refuseChangedSince } from '../lifecycle';
import { defineStaffTask, writeOptions } from '../task';
import { BRANCH_PARAMETER, choiceRow, closedRedo, ITEM_PARAMETER, row, STOCK_TASK_FLAGS, undoTargetOf, units, UNITS_PARAMETER } from './stockParts';

/**
 * Ask AI task: request stock. One item, saved and sent for approval by the Purchasing screen's own writes, as the
 * person who confirmed. Undo takes it back (withdraw, then delete the draft) while it still waits and nobody changed
 * it. Nothing is ordered and no stock moves.
 */
const args = v.object({
  branch_id: v.id('branches'), variant_id: v.id('productVariants'), quantity: v.number(),
  need_by: v.optional(v.string()), note: v.optional(v.string()),
});

const input = (request: typeof args.type) => ({
  branchId: request.branch_id, variantId: request.variant_id, quantity: request.quantity,
  ...(request.need_by ? { needBy: request.need_by } : {}), ...(request.note ? { note: request.note } : {}),
});

export const requestStock = defineStaffTask({
  kind: 'request_stock',
  op: 'create',
  capability: 'checkout',
  // Ask AI is for owners, and on top of that needs the requester role at the branch, which an owner holds only when given.
  ownerOnly: true,
  impact: 'normal',
  annotations: STOCK_TASK_FLAGS,
  offeredToAi: false,
  description: 'Request stock for a branch: one item, sent to a stock approver. It orders nothing and moves no stock.',
  args,
  toolParameters: {
    type: 'object',
    properties: {
      branch_id: BRANCH_PARAMETER, variant_id: ITEM_PARAMETER, quantity: UNITS_PARAMETER,
      need_by: { type: 'string', description: 'The day it is needed, as YYYY-MM-DD.' },
      note: { type: 'string', description: 'A note for the approver.' },
    },
    required: ['branch_id', 'variant_id', 'quantity'],
    additionalProperties: false,
  },
  readTools: [],
  async preview(ctx, actor, request) {
    const checked = await checkStockRequest(ctx, actor, input(request));
    const rows: CardRow[] = [
      row('stockBranch', checked.branchName), row('stockItem', checked.item), units('requestedUnits', checked.quantity),
      ...(checked.needBy ? [{ label: 'needBy', value: { type: 'date' as const, date: checked.needBy } }] : []),
      ...(checked.note ? [row('requestNote', checked.note)] : []),
      choiceRow('requestGoes', checked.noApprover ? 'noOtherApprover' : 'forApproval'),
    ];
    return { rows, expect: { item: checked.item, noApprover: checked.noApprover } };
  },
  async run(ctx, actor, request, _expect, { changeId }) {
    const sent = await sendStockRequest(ctx, actor, input(request), writeOptions(changeId).clientKey);
    return {
      result: { rows: [row('stockRequest', sent.reference), choiceRow('requestState', 'awaitingApproval')] },
      undo: { type: 'fields', targets: [{ table: 'purchaseRequests', id: sent.requestId, revisionAfter: sent.revision, before: {} }] },
    };
  },
  reverse: {
    async preview(ctx, actor, stored) {
      const target = undoTargetOf(stored, 'purchaseRequests');
      const request = await checkRequestTakeBack(ctx, actor, target.id, target.revisionAfter);
      if (!request) refuseChangedSince();
      return {
        rows: [row('stockBranch', request.branchName), row('stockRequest', request.reference), choiceRow('requestState', 'deleted')],
        expect: { revision: target.revisionAfter },
        irreversible: true,
      };
    },
    async run(ctx, actor, stored, _expect, { changeId }) {
      const target = undoTargetOf(stored, 'purchaseRequests');
      await takeBackStockRequest(ctx, actor, target.id, target.revisionAfter, writeOptions(changeId).clientKey);
      return { result: { rows: [choiceRow('requestState', 'deleted')] }, undo: closedRedo(stored) };
    },
  },
});
