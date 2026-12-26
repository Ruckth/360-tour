// @vitest-environment happy-dom
import { act, createElement, useEffect } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MessageLanguage } from 'convex/shared/guestProfileOptions';
import { GuestLanguageField, useNewGuestLanguage } from '@/components/admin/GuestLanguageField';

const query = vi.hoisted(() => vi.fn<(ref: unknown, args: unknown) => unknown>());
vi.mock('convex/react', () => ({ useQuery: query }));

let root: Root;
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  query.mockReset();
  root = createRoot(document.body.appendChild(document.createElement('div')));
});
afterEach(async () => { await act(async () => root.unmount()); document.body.innerHTML = ''; vi.unstubAllGlobals(); });

type Contact = { phone?: string; email?: string };
let language: MessageLanguage | undefined;
const report = (value: MessageLanguage | undefined) => { language = value; };
function Probe({ contact, start }: { contact: Contact; start?: MessageLanguage }) {
  const [value] = useNewGuestLanguage(contact, start);
  useEffect(() => report(value));
  return null;
}
const type = (contact: Contact, start?: MessageLanguage) => act(async () => root.render(createElement(Probe, { contact, start })));
const asked = () => query.mock.calls.at(-1)![1];

describe('the language of a new record', () => {
  it('sends nothing while the saved language loads or when none is saved', async () => {
    const contact = { phone: '+66810000001' };
    await type(contact);
    expect(asked()).toEqual({ phone: '+66810000001', email: undefined });
    expect(language).toBeUndefined();
    query.mockReturnValue(null);
    await type(contact);
    expect(language).toBeUndefined();
    query.mockReturnValue('fr');
    await type(contact);
    expect(language).toBe('fr');
  });

  it('asks only for a whole phone number or email', async () => {
    await type({ phone: '+66 81 00', email: 'guest@exa' });
    expect(asked()).toBe('skip');
    await type({ phone: '081 000 000', email: 'guest@example.c' });
    expect(asked()).toBe('skip');
    await type({ phone: '081 000 0001', email: 'guest@example.com' });
    expect(asked()).toEqual({ phone: '+66810000001', email: 'guest@example.com' });
  });

  it('starts from the stay or the rebooked record', async () => {
    await type({ phone: '+66810000001' }, 'de');
    expect(language).toBe('de');
    expect(asked()).toBe('skip');
  });
});

describe('the Language field', () => {
  const show = async (props: { value?: MessageLanguage; noticed?: MessageLanguage; emails?: boolean }) => {
    await act(async () => root.render(createElement(GuestLanguageField, { id: 'language', onChange: () => {}, value: undefined, ...props })));
    return document.querySelector('[role=combobox]')!.textContent;
  };
  const hint = 'Emails to the guest use it.';

  it('reads English when nothing is known, and mentions emails on stays only', async () => {
    expect(await show({})).toBe('English');
    expect(document.body.textContent).not.toContain(hint);
    await show({ emails: true });
    expect(document.body.textContent).toContain(hint);
  });

  it('says in words that a noticed language was not chosen', async () => {
    expect(await show({ noticed: 'fr' })).toBe('Not chosen (guest used Français)');
    expect(await show({ noticed: 'fr', value: 'en' })).toBe('English');
  });
});
