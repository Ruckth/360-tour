import schema from '../../convex/schema';

type Shape = { kind: string; isOptional: string; tableName?: string; fields?: Record<string, Shape>; element?: Shape; members?: Shape[]; value?: Shape };

/** Every field of a table that can hold words, a file or anything free-form, as `a.b` and `[]` for list items. */
export function textFields(table: keyof typeof schema.tables): string[] {
  const found = new Set<string>();
  const walk = (shape: Shape, path: string) => {
    if (['string', 'any', 'bytes'].includes(shape.kind) || shape.kind === 'id' && shape.tableName === '_storage') found.add(path);
    else if (shape.kind === 'record') found.add(path);
    else if (shape.kind === 'object') for (const [key, field] of Object.entries(shape.fields!)) walk(field, path ? `${path}.${key}` : key);
    else if (shape.kind === 'array') walk(shape.element!, `${path}[]`);
    else if (shape.kind === 'union') for (const member of shape.members!) walk(member, path);
  };
  walk((schema.tables[table] as unknown as { validator: Shape }).validator, '');
  return [...found];
}
