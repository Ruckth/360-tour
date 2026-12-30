import { convexTest } from 'convex-test';
import { getFunctionName, makeFunctionReference, type FunctionArgs, type FunctionReference } from 'convex/server';
import { createElement, type ComponentProps, type ReactNode } from 'react';
import type { Root } from 'react-dom/client';
import { IntlProvider } from 'use-intl';
import schema from '../../convex/schema';
import { asTestOwner } from '../../convex/testing/staff.test-support';
import commerce from '../../messages/commerce/en.json';
import { ConfirmProvider } from '@/components/admin/ConfirmDialog';
import { act, track } from './checkout-act';
import { createTestConvex, FixtureProvider } from './convex-client';

/*
 * Two owners on the real Convex functions (convex-test): `me`, whose screen is rendered, and a colleague
 * who saves while it is open.
 */
const modules = import.meta.glob('/convex/**/*.ts');
const intl = { locale: 'en', messages: commerce, timeZone: 'Asia/Bangkok', children: null } as unknown as ComponentProps<typeof IntlProvider>;

export async function twoPeople() {
  const t = convexTest(schema, modules);
  const me = await asTestOwner(t, { email: 'me@example.com', emailVerified: true, tokenIdentifier: 'me' });
  const colleague = await asTestOwner(t, { email: 'colleague@example.com', emailVerified: true, tokenIdentifier: 'colleague' });
  /** Every write this screen sent, in order, as sent. */
  const sent: [string, Record<string, unknown>][] = [];
  const client = createTestConvex({
    query: (name, args) => me.query(makeFunctionReference<'query'>(name), args),
    mutation: (name, args) => track((async () => {
      sent.push([name, args]);
      const result = await me.mutation(makeFunctionReference<'mutation'>(name), args);
      await client.refresh();
      return result;
    })()),
  });
  return {
    t, me, colleague, client, sent,
    /** The colleague saves and my screen hears of it, or (`unheard`) not yet. */
    colleagueSaves: <F extends FunctionReference<'mutation'>>(ref: F, args: FunctionArgs<F>, { unheard = false } = {}) => act(async () => {
      await colleague.mutation(ref as FunctionReference<'mutation'>, args);
      if (!unheard) await client.refresh();
    }),
    /** My next save of this kind is stored, but its answer never arrives. */
    loseNextAnswer(ref: FunctionReference<'mutation'>) {
      const undo = client.override(ref, async (args, next) => {
        undo();
        await next(args);
        throw new Error('The connection was lost');
      });
    },
    sentTo: (ref: FunctionReference<'mutation'>) => sent.filter(([name]) => name === getFunctionName(ref)).map(([, args]) => args),
    render: (root: Root, node: ReactNode) => act(async () => root.render(
      createElement(FixtureProvider, { backend: client }, createElement(IntlProvider, intl, createElement(ConfirmProvider, null, node))),
    )),
  };
}

export const settle = async () => { for (let i = 0; i < 6; i++) await act(async () => { await new Promise((resolve) => setTimeout(resolve, 5)); }); };

export const buttons = (scope: ParentNode = document) => [...scope.querySelectorAll<HTMLButtonElement>('button')];
export const button = (name: string | RegExp, scope: ParentNode = document) => buttons(scope).find((item) => {
  const label = item.getAttribute('aria-label') ?? item.textContent?.trim() ?? '';
  return typeof name === 'string' ? label === name : name.test(label);
});
export const tap = async (name: string | RegExp, scope?: ParentNode) => {
  for (let i = 0; i < 10 && !button(name, scope); i++) await settle();
  const found = button(name, scope);
  if (!found) throw new Error(`No button ${name} in: ${document.body.textContent}`);
  if (found.disabled) throw new Error(`Button ${name} is disabled`);
  await act(async () => found.click());
  await settle();
};
export const field = (label: string) => {
  const found = [...document.querySelectorAll('label')].find((item) => item.textContent?.trim().startsWith(label));
  const input = found && (document.getElementById(found.htmlFor) ?? found.querySelector('input'));
  if (!input) throw new Error(`No field ${label}`);
  return input as HTMLInputElement | HTMLTextAreaElement;
};
/** Sets what a box holds, as typing does. */
export const type = (label: string, value: string) => act(async () => {
  const input = field(label);
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), 'value')!.set!.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
});
export const clashNotice = () => document.querySelector<HTMLElement>('[data-clash]')?.textContent ?? '';
export const submit = async (inside = '[role="dialog"]') => {
  await act(async () => document.querySelector<HTMLFormElement>(`${inside} form`)!.requestSubmit());
  await settle();
};
