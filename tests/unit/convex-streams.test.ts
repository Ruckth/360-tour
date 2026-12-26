import { expect, it } from 'vitest';
import { STREAM_INDEXES, type streams } from '../../convex/lib/streams';
import schema from '../../convex/schema';

it('walks the indexes the schema has, field for field', () => {
  const listed = Object.entries(STREAM_INDEXES).flatMap(([table, indexes]) => Object.entries(indexes as Record<string, readonly string[]>).map(([name, fields]) => [table, name, [...fields]]));
  const real = listed.map(([table, name]) => {
    const index = schema.tables[table as keyof typeof schema.tables][' indexes']().find((entry) => entry.indexDescriptor === name);
    return [table, name, index ? [...index.fields, '_creationTime'] : 'not in the schema'];
  });
  expect(listed).toEqual(real);
});

it('takes no table or index that is not listed, which would only fail once it is called', () => {
  // Never called: the types are the test.
  const wrong = (db: ReturnType<typeof streams>) => {
    // @ts-expect-error: an index of the table that isn't listed.
    db.query('bookings').withIndex('by_status_checkIn');
    // @ts-expect-error: a table that isn't listed.
    db.query('orders');
    return db.query('bookings').withIndex('by_customerId_and_checkIn');
  };
  expect(wrong).toBeTypeOf('function');
});
