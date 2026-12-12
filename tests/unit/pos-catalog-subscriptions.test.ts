// @vitest-environment happy-dom
import { getFunctionName, type FunctionReference } from 'convex/server';
import { act, createElement, Component, type ReactNode, type ComponentProps, useEffect } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useCatalog } from '@/components/checkout/CheckoutView';
import type { Catalog } from '@/components/checkout/types';
const state = vi.hoisted(() => ({ values: {} as Record<string, unknown>, calls: vi.fn() }));
vi.mock('convex/react', async (original) => ({ ...await original<object>(), useQuery: (ref: FunctionReference<'query'>) => {
  const name = getFunctionName(ref); state.calls(name);
  const value = state.values[name]; if (value instanceof Error) throw value; return value;
} }));
let root: Root, current: Catalog | undefined;
const items = { services: [], rooms: [], extras: [], staff: [] };
function Probe() { const catalog = useCatalog(); useEffect(() => { current = catalog; }); return createElement('p', null, catalog ? catalog.frequent.join(',') : 'Loading'); }
class Boundary extends Component<{ children: ReactNode }, { error: boolean }> {
  state = { error: false };
  static getDerivedStateFromError() { return { error: true }; }
  render() { return this.state.error ? 'Catalog error' : this.props.children; }
}
const render = () => act(async () => root.render(createElement(Boundary, {} as ComponentProps<typeof Boundary>, createElement(Probe))));
beforeEach(() => { state.values = {}; state.calls.mockClear(); vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); root = createRoot(document.body.appendChild(document.createElement('div'))); });
afterEach(async () => { await act(async () => root.unmount()); document.body.innerHTML = ''; vi.restoreAllMocks(); vi.unstubAllGlobals(); });
it('waits for both reactive queries and composes live ranking and catalog edits without defaulting unresolved ranking', async () => {
  await render(); expect(current).toBeUndefined();
  state.values['pos/catalog:stableCatalog'] = items;
  await render(); expect(current).toBeUndefined();
  state.values['pos/catalog:recentCatalogRanking'] = [];
  await render(); expect(current).toEqual({ ...items, frequent: [] });
  const loaded = current;
  await render(); expect(current).toBe(loaded);
  state.values['pos/catalog:recentCatalogRanking'] = ['extra:Tea'];
  await render(); expect(current?.frequent).toEqual(['extra:Tea']);
  expect(current?.services).toBe(items.services);
  const ranked = current;
  state.values['pos/catalog:recentCatalogRanking'] = ['extra:Tea'];
  await render(); expect(current).toBe(ranked);
  const services = [{ _id: 's', name: 'Edited', price: 20000, imageUrl: '/new.jpg' }];
  state.values['pos/catalog:stableCatalog'] = { ...items, services };
  await render(); expect(current?.services).toBe(services);
  expect(current?.frequent).toEqual(['extra:Tea']);
  expect(new Set(state.calls.mock.calls.map(c => c[0]))).toEqual(new Set(['pos/catalog:stableCatalog', 'pos/catalog:recentCatalogRanking']));
});
it('also waits when ranking resolves before catalog', async () => {
  state.values['pos/catalog:recentCatalogRanking'] = ['extra:Tea'];
  await render(); expect(current).toBeUndefined();
  state.values['pos/catalog:stableCatalog'] = items;
  await render(); expect(current?.frequent).toEqual(['extra:Tea']);
});
it.each(['pos/catalog:stableCatalog', 'pos/catalog:recentCatalogRanking'])('propagates errors from %s to checkout error handling', async name => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  state.values = { 'pos/catalog:stableCatalog': items, 'pos/catalog:recentCatalogRanking': [], [name]: new Error('Offline') };
  await render(); expect(document.body.textContent).toContain('Catalog error');
});
