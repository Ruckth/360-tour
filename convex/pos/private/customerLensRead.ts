import type { QueryCtx } from '../../_generated/server';
import { marketingAccess } from '../../auth/model';
import type { CustomerLens } from '../../shared/customerLens';
import { staffCustomerLens, type CustomerStaff } from './customerAccess';

/**
 * The full lens for a signed-in staff member, finance included. Service finance access is a Marketing
 * grant, read only when the lens could show finance at all (as canSeeFinance did before the lens).
 */
export async function readCustomerLens(ctx: QueryCtx, staff: CustomerStaff): Promise<CustomerLens> {
	const finance = staffCustomerLens(staff, true).finance && (await marketingAccess(ctx)).capabilities.serviceFinance;
	return staffCustomerLens(staff, finance);
}
