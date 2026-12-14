// @vitest-environment happy-dom
import { act, createElement, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { QuantityStepper } from '@/components/ui/quantity-stepper';

let root: Root;
const changes = vi.fn<(next: number) => void>();

/** Holds the count like a real caller, so steps build on each other. */
function Harness({ start, min, max }: { start: number; min: number; max: number }) {
  const [value, setValue] = useState(start);
  return createElement(QuantityStepper, {
    value, min, max,
    onChange: (next: number) => { changes(next); setValue(next); },
    decreaseLabel: 'Remove child', increaseLabel: 'Add child',
    limitMessage: 'Pool Villa hosts up to 4 guests.',
  });
}
const render = (props: { start: number; min?: number; max: number }) =>
  act(async () => root.render(createElement(Harness, { min: 0, ...props })));
const button = (name: string) => document.querySelector<HTMLButtonElement>(`button[aria-label="${name}"]`)!;
const shown = () => document.querySelector('[aria-hidden="true"].tabular-nums')?.textContent;
const status = () => document.querySelector('[role=status]')!.textContent;
const read = () => document.querySelector('.sr-only:not([role])')?.textContent;
const pointer = (target: HTMLElement, type: string) =>
  act(async () => { target.dispatchEvent(new PointerEvent(type, { bubbles: true, button: 0 })); });
/** A mouse or touch click reports detail 1; a keyboard press (and element.click()) reports 0. */
const pointerClick = (target: HTMLElement) =>
  act(async () => { target.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 })); });

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  changes.mockReset();
  root = createRoot(document.body.appendChild(document.createElement('div')));
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = '';
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('steps once per tap and stops at the least', async () => {
  await render({ start: 1, max: 4 });
  expect(shown()).toBe('1');
  await act(async () => button('Add child').click());
  expect(changes).toHaveBeenLastCalledWith(2);
  expect(shown()).toBe('2');
  expect(read()).toBe('2');
  await act(async () => button('Remove child').click());
  await act(async () => button('Remove child').click());
  expect(changes.mock.calls.map(([next]) => next)).toEqual([2, 1, 0]);
  expect(button('Remove child').disabled).toBe(true);
});

it('keeps + pressable at the most and says why it stopped', async () => {
  await render({ start: 4, max: 4 });
  const add = button('Add child');
  expect(add.disabled).toBe(false);
  expect(add.getAttribute('aria-disabled')).toBe('true');
  expect(status()).toBe('');
  await act(async () => add.click());
  expect(changes).not.toHaveBeenCalled();
  expect(status()).toBe('Pool Villa hosts up to 4 guests.');
});

it('repeats while held, stops at the most, and swallows the click that ends the hold', async () => {
  vi.useFakeTimers();
  await render({ start: 0, max: 3 });
  const add = button('Add child');
  await pointer(add, 'pointerdown');
  await act(async () => { vi.advanceTimersByTime(379); });
  expect(changes).not.toHaveBeenCalled();
  await act(async () => { vi.advanceTimersByTime(1000); });
  expect(changes.mock.calls.map(([next]) => next)).toEqual([1, 2, 3]);
  expect(status()).toBe('Pool Villa hosts up to 4 guests.');
  await pointer(add, 'pointerup');
  await pointerClick(add);
  expect(changes).toHaveBeenCalledTimes(3);
});

it('still steps on a keyboard press after a hold that ended without a click', async () => {
  vi.useFakeTimers();
  await render({ start: 0, max: 9 });
  const add = button('Add child');
  await pointer(add, 'pointerdown');
  await act(async () => { vi.advanceTimersByTime(400); });
  await pointer(add, 'pointerup');
  expect(changes.mock.calls.map(([next]) => next)).toEqual([1]);
  // No click came (a touch long-press); Enter on the focused button must not be swallowed.
  await act(async () => add.click());
  expect(changes.mock.calls.map(([next]) => next)).toEqual([1, 2]);
});

// React builds pointerleave from pointerout, and onBlur from focusout.
it.each<[string, (add: HTMLButtonElement) => void]>([
  ['the pointer leaves', (add) => add.dispatchEvent(new PointerEvent('pointerout', { bubbles: true, relatedTarget: document.body }))],
  ['the browser takes it for a scroll', (add) => add.dispatchEvent(new PointerEvent('pointercancel', { bubbles: true }))],
  ['the button loses pointer capture', (add) => add.dispatchEvent(new PointerEvent('lostpointercapture', { bubbles: true }))],
  ['the button loses focus (alt-tab)', (add) => add.blur()],
])('ends a hold when %s', async (_, end) => {
  vi.useFakeTimers();
  await render({ start: 0, max: 9 });
  const add = button('Add child');
  add.focus();
  await pointer(add, 'pointerdown');
  await act(async () => { vi.advanceTimersByTime(400); });
  expect(changes).toHaveBeenCalledTimes(1);
  await act(async () => end(add));
  await act(async () => { vi.advanceTimersByTime(2000); });
  expect(changes).toHaveBeenCalledTimes(1);
});
