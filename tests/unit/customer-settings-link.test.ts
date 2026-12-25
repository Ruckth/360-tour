import { describe, expect, it } from 'vitest';
import { adminNavFor } from '@/components/admin/admin-access';
import { ADMIN_NAV } from '@/components/admin/admin-routes';

type Access = NonNullable<Parameters<typeof adminNavFor>[0]>;
const capabilities = { checkout: true, customers: true, operations: true, chats: true, bookings: true, marketing: false, manageTeam: false, staffPay: false } as unknown as Access['capabilities'];
const person = (more: Partial<Access>): Access => ({ role: 'manager', capabilities, companyScope: true, ...more });
const customers = (access: Access) => adminNavFor(access).find((item) => item.href === '/admin/customers');

describe('Customer settings in the menu', () => {
  it('leaves the menu as it was without the setup switch or with the page off', () => {
    for (const role of ['owner', 'manager'] as const) {
      expect(customers(person({ role }))).toEqual(ADMIN_NAV.find((item) => item.href === '/admin/customers'));
    }
  });

  it('adds it under Customers for someone who may set up, owners included', () => {
    for (const role of ['owner', 'manager', 'cashier'] as const) {
      expect(customers(person({ role, customerSetup: true, customerPages: true }))?.children?.map((child) => child.href)).toEqual(['/admin/customers', '/admin/customers/settings']);
    }
  });

  it('adds nothing for someone whose Customers does not open', () => {
    expect(customers(person({ role: 'cashier', companyScope: false, customerSetup: true }))).toBeUndefined();
  });
});
