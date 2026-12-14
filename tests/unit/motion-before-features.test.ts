// @vitest-environment happy-dom
import { act, createElement, useState, type ComponentProps } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ExpandableContent } from '@/components/ui/expandable';
import { QuantityStepper } from '@/components/ui/quantity-stepper';

// Motion's animation features load in their own chunk; hold them back until a test lets them in.
const gate = vi.hoisted(() => {
  let open = () => {};
  const promise = new Promise<void>((resolve) => { open = resolve; });
  return { promise, open: () => open() };
});
vi.mock('@/components/ui/motion-features', async () => {
  await gate.promise;
  return { default: (await vi.importActual<typeof import('motion/react')>('motion/react')).domAnimation };
});

let root: Root;
const onOpened = vi.fn();
const show = (open: boolean) => {
  const props = { open, id: 'panel', onOpened, children: null } satisfies ComponentProps<typeof ExpandableContent>;
  return act(async () => root.render(createElement(ExpandableContent, props, createElement('button', { type: 'button' }, '90 min'))));
};
const panel = () => document.getElementById('panel');
// Motion writes a hidden start as 0.001, not 0.
const opacity = (element: HTMLElement) => Number(element.style.opacity || 1);

function Stepper() {
  const [value, setValue] = useState(1);
  return createElement(QuantityStepper, { value, max: 4, onChange: setValue, decreaseLabel: 'Remove', increaseLabel: 'Add' });
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  onOpened.mockReset();
  root = createRoot(document.body.appendChild(document.createElement('div')));
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
});

it('opens and closes at once, fully shown, before the features arrive', async () => {
  await show(false);
  await show(true);
  // Not stuck at the first frame (height 0, transparent): the end state, and "opened" right away.
  expect(panel()?.textContent).toBe('90 min');
  expect(panel()!.style.height).not.toMatch(/^0/);
  expect(opacity(panel()!)).toBe(1);
  expect(onOpened).toHaveBeenCalledOnce();
  await show(false);
  expect(panel()).toBeNull();
});

it('shows a new count as it is, before the features arrive', async () => {
  await act(async () => root.render(createElement(Stepper)));
  await act(async () => document.querySelector<HTMLButtonElement>('button[aria-label="Add"]')!.click());
  const rolled = document.querySelector<HTMLElement>('[aria-hidden="true"].tabular-nums > span')!;
  expect(rolled.textContent).toBe('2');
  expect(opacity(rolled)).toBe(1);
  expect(rolled.style.transform).not.toContain('translate');
});

it('reports "opened" once per opening after the features arrive', async () => {
  gate.open();
  await show(false);
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
  await show(true);
  expect(panel()?.textContent).toBe('90 min');
  expect(onOpened).toHaveBeenCalledOnce();
  await show(false);
  expect(panel()).toBeNull();
});
