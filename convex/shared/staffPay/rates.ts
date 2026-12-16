import { SYSTEM_GROUP_ID, type PayProgramme, type Rate, type SaleType } from './programme';
import type { PlanGroup } from './plans';

/** The commission group a plan earns in: a level follower takes the level's group; no level or an unknown group is “No commission”. */
export function groupIdFor(programme: PayProgramme, plan: { levelId: string | null; group: PlanGroup }): string {
  const exists = (id: string | undefined) => id !== undefined && programme.groups.some(group => group.id === id);
  const id = 'groupId' in plan.group
    ? plan.group.groupId
    : programme.levels.find(level => level.id === plan.levelId)?.groupId;
  return exists(id) ? id! : SYSTEM_GROUP_ID;
}

/** The most specific rate wins: a line override, then an item override, then a category override, then the group's rate. */
export function resolveRate(
  programme: PayProgramme, groupId: string, saleType: SaleType, item: { itemId?: string; categoryId?: string }, override?: Rate,
): { rate: Rate; scope: 'override' | 'item' | 'category' | 'group' } {
  if (override) return { rate: override, scope: 'override' };
  const group = programme.groups.find(g => g.id === groupId) ?? programme.groups.find(g => g.id === SYSTEM_GROUP_ID);
  if (!group) return { rate: { kind: 'none' }, scope: 'group' };
  const find = (scope: 'item' | 'category', refId: string | undefined) =>
    refId === undefined ? undefined : group.overrides.find(o => o.saleType === saleType && o.scope === scope && o.refId === refId);
  const byItem = find('item', item.itemId);
  if (byItem) return { rate: byItem.rate, scope: 'item' };
  const byCategory = find('category', item.categoryId);
  if (byCategory) return { rate: byCategory.rate, scope: 'category' };
  return { rate: group.rates[saleType], scope: 'group' };
}
