import { expect, it } from 'vitest';
import { STREAM_INDEXES } from '../../convex/lib/streams';
import schema from '../../convex/schema';

it('walks the indexes the schema has, field for field', () => {
  const listed = Object.entries(STREAM_INDEXES).flatMap(([table, indexes]) => Object.entries(indexes as Record<string, readonly string[]>).map(([name, fields]) => [table, name, [...fields]]));
  const real = listed.map(([table, name]) => {
    const index = schema.tables[table as keyof typeof schema.tables][' indexes']().find((entry) => entry.indexDescriptor === name);
    return [table, name, index ? [...index.fields, '_creationTime'] : 'not in the schema'];
  });
  expect(listed).toEqual(real);
});
