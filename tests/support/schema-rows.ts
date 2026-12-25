import type { Id, TableNames } from '../../convex/_generated/dataModel';
import type { MutationCtx } from '../../convex/_generated/server';
import schema from '../../convex/schema';

type Shape = { kind: string; isOptional: string; tableName?: string; fields?: Record<string, Shape>; element?: Shape; members?: Shape[]; value?: unknown; key?: Shape };
const validatorOf = (table: TableNames) => (schema.tables[table] as unknown as { validator: Shape }).validator;

/**
 * One row of any table, built from its schema: what `set` names by path (`a.b`, `c[].d`), every other
 * required field with a dull value, and optional fields only on the way to a named one. A required id
 * of another table points at a dull row of it.
 */
export async function insertRow<T extends TableNames>(ctx: MutationCtx, table: T, set: Record<string, unknown> = {}, stubs = new Map<string, string>()): Promise<Id<T>> {
  const named = (at: string) => Object.keys(set).some(path => path === at || path.startsWith(`${at}.`) || path.startsWith(`${at}[]`));
  const make = async (shape: Shape, at: string): Promise<unknown> => {
    if (at in set) return set[at];
    switch (shape.kind) {
      case 'string': return 'x';
      case 'float64': return 1;
      case 'int64': return 1n;
      case 'boolean': return false;
      case 'null': return null;
      case 'literal': return shape.value;
      case 'any': return {};
      case 'bytes': return new ArrayBuffer(1);
      case 'record': return {};
      case 'id': {
        const other = shape.tableName!;
        if (other === '_storage') return ctx.storage.store(new Blob(['dull']));
        let stub = stubs.get(other);
        if (!stub) { stubs.set(other, ''); stubs.set(other, stub = await insertRow(ctx, other as TableNames, {}, stubs)); }
        return stub;
      }
      case 'array': return named(`${at}[]`) ? [await make(shape.element!, `${at}[]`)] : [];
      case 'union': {
        const fits = (member: Shape) => member.kind !== 'object'
          || Object.keys(set).filter(path => path.startsWith(`${at}.`)).every(path => path.slice(at.length + 1).split('.')[0].replace('[]', '') in member.fields!);
        return make(shape.members!.find(member => member.kind !== 'null' && fits(member)) ?? shape.members![0], at);
      }
      case 'object': {
        const out: Record<string, unknown> = {};
        for (const [key, field] of Object.entries(shape.fields!)) {
          const path = at ? `${at}.${key}` : key;
          if (field.isOptional !== 'optional' || named(path)) out[key] = await make(field, path);
        }
        return out;
      }
      default: throw new Error(`No value for ${shape.kind} at ${table}.${at}`);
    }
  };
  return ctx.db.insert(table, await make(validatorOf(table), '') as never) as Promise<Id<T>>;
}
