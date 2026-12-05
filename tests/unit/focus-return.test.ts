// @vitest-environment happy-dom
// A dialog closed while a page loads hands its opener to that loading page region (one admin shell),
// for a navigation that ends on the same page. Another shell, mounted later, never sees it.
import { afterEach, expect, it } from 'vitest';
import { keepFocusOnClose, PAGE_LOADING, takeDeferredFocus } from '@/lib/focus-return';

const region = (loading: boolean) => {
  const main = document.body.appendChild(document.createElement('main'));
  if (loading) main.setAttribute(PAGE_LOADING, '');
  return main;
};
afterEach(() => {
  document.body.innerHTML = '';
});

it('keeps the opener for the shell whose page was loading, once, and never for a shell mounted later', () => {
  const opener = document.body.appendChild(document.createElement('button'));
  const first = region(true);
  expect(keepFocusOnClose(opener)).toBe(true);

  // That shell leaves (its page loaded outside the admin), and Back mounts a new one.
  first.remove();
  const second = region(false);
  expect(takeDeferredFocus(second)).toBeNull();
  expect(takeDeferredFocus(first)).toEqual({ opener });
  expect(takeDeferredFocus(first)).toBeNull();
});

it('never keeps <body> or a removed element as the opener', () => {
  const main = region(true);
  expect(keepFocusOnClose(document.body)).toBe(true);
  expect(takeDeferredFocus(main)).toEqual({ opener: null });

  const removed = document.createElement('button');
  expect(keepFocusOnClose(removed)).toBe(true);
  expect(takeDeferredFocus(main)).toEqual({ opener: null });
});

it('lets focus go back to the opener when no page is loading', () => {
  region(false);
  expect(keepFocusOnClose(document.body.appendChild(document.createElement('button')))).toBe(false);
});
