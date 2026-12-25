import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { isStaffRoute } from '../../src/components/admin/customer-visit/steps/hand-over/staff-routes';

/*
 * Every page is either behind the hand-over lock (signed-in staff) or listed here as one that isn't. A new
 * route that is neither fails, so a staff page can't be left open to a customer holding the device.
 */

/** Pages the lock leaves alone: public and guest pages, the partner's own portal and the till's customer display. */
const NOT_STAFF = /^\/(\{-\$locale\}|partners|display|sign-in|sign-up)(\/|$)/;
/** Files that answer a request and draw no page. */
const NOT_A_PAGE = /^(api\..+|robots\[\.\]txt|sitemap\[\.\]xml)\.ts$|^__root\.tsx$/;

const pages = readdirSync('src/start-app/routes')
  .filter(file => !NOT_A_PAGE.test(file))
  .map(file => `/${file.replace(/\.tsx?$/, '').replace(/(^|\.)index$/, '').replaceAll('.', '/')}`);

describe('staff routes and the hand-over lock', () => {
  it('knows every page as a staff page or not one', () => {
    expect(pages.filter(page => isStaffRoute(page) === NOT_STAFF.test(page))).toEqual([]);
  });

  it('locks the pages a signed-in staff member can open', () => {
    expect(pages.filter(isStaffRoute)).toEqual(expect.arrayContaining(['/admin/today', '/service-fulfillment/$appointmentId', '/my-pay']));
    expect(pages.filter(isStaffRoute).length).toBeGreaterThan(40);
  });

  it('is put there by the root route, by the matched route', () => {
    expect(readFileSync('src/start-app/routes/__root.tsx', 'utf8')).toMatch(/matches\.some\(\(match\) => isStaffRoute\(match\.routeId\)\)[\s\S]*<HandOverGate>/);
  });
});
