// invariant-only: plain Errors here are invariants: callers treat ConvexError as a refusal and must not swallow these. User-facing refusals use shared/refuse.
import { ConvexError, convexToJson, v } from 'convex/values';
import type { MutationCtx } from '../../_generated/server';
import type { StaffActor } from '../../auth/model';
import { reserveWrites } from '../../lib/readBudget';
import type { systemEditReasons } from '../../shared/commerce/reasons';
import { resolveCommerceSettings, type CommerceSettings } from '../validators';
import { adjust, type AdjustmentCommand, type AdjustmentWriter } from './adjustments';
import { settingsDocument } from './readSettings';

export const settingsEditArgs = {
  expectedRevision: v.number(),
  clientKey: v.string(),
  reason: v.string(),
};

export const settingsEditResult = v.object({
  status: v.literal('applied'),
  revision: v.number(),
  adjustmentId: v.id('commerceAdjustments'),
});

type AuditValue = AdjustmentCommand['input'][string];
export type AuditValues = { [K in keyof CommerceSettings]?: (value: NonNullable<CommerceSettings[K]>) => AuditValue };
function audited(values: AuditValues | undefined, key: string, value: unknown): AuditValue {
  const summarize = values?.[key as keyof CommerceSettings] as ((value: unknown) => AuditValue) | undefined;
  return value !== null && summarize ? summarize(value) : value as AuditValue;
}

/** `reason`: the person's words (reason code `other`), or a fixed `reasonCode` History translates, with optional words. */
type SettingsEdit = Pick<AdjustmentCommand, 'expectedRevision' | 'clientKey' | 'input' | 'kind' | 'origin'>
  & ({ reason: string; reasonCode?: never } | { reasonCode: (typeof systemEditReasons)[number]; reason?: string });

export async function editCommerceSettings(
  ctx: MutationCtx, actor: StaffActor, { reason, reasonCode, ...edit }: SettingsEdit,
  changes: (current: CommerceSettings) => Promise<Partial<CommerceSettings>>,
  afterApply?: () => Promise<void>,
  /** How a field is kept in the adjustment audit, when its full value doesn't belong there (default: as is). */
  auditValues?: AuditValues,
) {
  const row = await settingsDocument(ctx);
  const current = resolveCommerceSettings(row);
  if (!row) reserveWrites(ctx, 1);
  const targetId = row?._id ?? await ctx.db.insert('commerceSettings', { key: 'default', ...current });

  const writer: AdjustmentWriter = {
    assertScope: async (_ctx, _actor, { target }) => {
      if (target.targetType !== 'settings' || target.targetId !== targetId) {
        throw new ConvexError({ code: 'SETTINGS_SCOPE_DENIED', message: 'Checkout settings could not be found.' });
      }
    },
    prepare: async () => {
      const patch = await changes(current);
      const before: AdjustmentCommand['input'] = {};
      const after: AdjustmentCommand['input'] = {};
      for (const [key, value] of Object.entries(patch)) {
        const previous = current[key as keyof CommerceSettings] ?? null;
        const next = value ?? null;
        if (JSON.stringify(convexToJson(previous)) !== JSON.stringify(convexToJson(next))) {
          before[key] = audited(auditValues, key, previous);
          after[key] = audited(auditValues, key, next);
        }
      }
      if (!Object.keys(after).length) {
        throw new ConvexError({ code: 'SETTINGS_UNCHANGED', message: 'These checkout settings are already saved.' });
      }
      return {
        before, after,
        apply: async ({ revisionAfter }) => {
          reserveWrites(ctx, 1);
          await ctx.db.patch('commerceSettings', targetId, { ...patch, revision: revisionAfter });
          await afterApply?.();
          return [];
        },
      };
    },
  };
  const result = await adjust(ctx, actor, {
    ...edit, target: { targetType: 'settings', targetId }, reasonCode: reasonCode ?? 'other', ...(reason ? { reasonText: reason } : {}),
  }, writer);
  if (result.status !== 'applied' || result.effects.length) throw new Error('Unexpected settings adjustment result');
  return { status: result.status, revision: result.revision, adjustmentId: result.adjustmentId };
}
