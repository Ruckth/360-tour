import type { Id } from 'convex/_generated/dataModel';
import { expect, it } from 'vitest';
import { reviewProductDraft, type ProductDraft } from '@/components/stock/stock-product-draft';

it('keeps the proposed fixed price when a concurrent edit changes the saved range minimum', () => {
  const range = { minimum: 10000, maximum: 20000, deposit: 5000, conditions: 'As agreed' };
  const base = {
    name: 'Oil', categoryId: '', vatProfile: 'standard',
    variants: [{ key: 'standard', variantId: 'standard' as Id<'productVariants'>, label: 'Standard', sku: '', status: 'active', priceBaht: '100', rangedPrice: range }],
  } satisfies ProductDraft;
  const latest = {
    ...base,
    variants: [{ ...base.variants[0], priceBaht: '120', rangedPrice: { ...range, minimum: 12000 } }],
  };
  const draft = { ...base, variants: [{ ...base.variants[0], rangedPrice: undefined }] };
  const keepDraft = reviewProductDraft(base, latest, draft, new Set());
  expect(keepDraft.changes).toContainEqual(expect.objectContaining({ key: 'standard-price', conflict: true }));
  expect(keepDraft.merged.variants[0]).toMatchObject({ priceBaht: '100', rangedPrice: undefined });
  const takeLatest = reviewProductDraft(base, latest, draft, new Set(['standard-price']));
  expect(takeLatest.merged.variants[0]).toEqual(latest.variants[0]);
});

it('reviews concurrent edits to the pack conversion as one choice', () => {
  const base = {
    name: 'Oil', categoryId: '', vatProfile: 'standard',
    variants: [{ key: 'oil', variantId: 'oil' as Id<'productVariants'>, label: 'Standard', sku: '', status: 'active',
      priceBaht: '100', stockUnit: 'ml', packLabel: 'Bottle', packSize: '500' }],
  } satisfies ProductDraft;
  const latest = { ...base, variants: [{ ...base.variants[0], packSize: '750' }] };
  const draft = { ...base, variants: [{ ...base.variants[0], packLabel: 'Pouch' }] };
  const keep = reviewProductDraft(base, latest, draft, new Set());
  expect(keep.changes).toContainEqual(expect.objectContaining({ key: 'oil-pack', conflict: true }));
  expect(keep.merged.variants).toEqual(draft.variants);
  expect(reviewProductDraft(base, latest, draft, new Set(['oil-pack'])).merged.variants).toEqual(latest.variants);
});
