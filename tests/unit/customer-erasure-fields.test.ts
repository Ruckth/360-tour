import { describe, expect, it } from 'vitest';
import schema from '../../convex/schema';
import { ERASURE_RULES, ERASURE_STAGES, type ErasureRule } from '../../convex/visits/private/erasure/rules';
import { textFields } from '../support/schema-fields';
import { KEPT } from '../support/erasure-kept';

const tables = Object.keys(schema.tables) as (keyof typeof schema.tables)[];
const ruleOf = (table: string) => (ERASURE_RULES as Record<string, ErasureRule>)[table];
const named = (rule: ErasureRule | undefined) => [
  ...rule?.name ?? [], ...rule?.erase ?? [], ...rule?.text ?? [], ...rule?.by ?? [], ...rule?.custom ?? [], ...rule?.handled ?? [], ...rule?.spent ?? [], ...(rule?.contacts ?? []).flatMap(contact => [contact.name, contact.id, ...contact.phone ?? [], ...contact.email ?? []]),
].filter(path => path !== undefined);
const within = (field: string, path: string) => field === path || field.startsWith(`${path}.`) || field.startsWith(`${path}[]`);

describe('erasing a customer covers the schema', () => {
  it('names every text, file and free-form field: erased, replaced, or read over and kept', () => {
    const unlisted = tables.flatMap(table => {
      const rule = ruleOf(table), kept = KEPT[table]?.split(' ') ?? [];
      if (rule?.drop) return [];
      return textFields(table).filter(field => !kept.includes(field) && !named(rule).some(path => within(field, path))).map(field => `${table}.${field}`);
    });
    // A new field: decide in visits/private/erasure/rules.ts, or add it to tests/support/erasure-kept.ts.
    expect(unlisted).toEqual([]);
  });

  it('lists nothing the schema no longer has, and keeps nothing it erases', () => {
    const stale: string[] = [];
    for (const [table, fields] of Object.entries(KEPT)) {
      expect(tables).toContain(table);
      const real = textFields(table as (typeof tables)[number]);
      for (const field of fields.split(' ')) {
        if (!real.includes(field)) stale.push(`kept ${table}.${field}`);
        if (named(ruleOf(table)).some(path => within(field, path))) stale.push(`both ${table}.${field}`);
      }
    }
    for (const [table, rule] of Object.entries(ERASURE_RULES as Record<string, ErasureRule>)) {
      const real = textFields(table as (typeof tables)[number]);
      for (const path of [...rule.name ?? [], ...rule.erase ?? [], ...rule.text ?? [], ...rule.by ?? [], ...rule.custom ?? [], ...rule.spent ?? []]) if (!real.some(field => within(field, path))) stale.push(`rule ${table}.${path}`);
    }
    expect(stale).toEqual([]);
  });

  it('looks at every table with a rule, and erases it twice', () => {
    for (const table of Object.keys(ERASURE_RULES)) {
      expect(ERASURE_STAGES.look).toContain(`find:${table}`);
      expect(ERASURE_STAGES.erase).toContain(table);
      expect(ERASURE_STAGES.erase).toContain(`again:${table}`);
    }
  });
});
