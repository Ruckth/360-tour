/**
 * When recording check-in or check-out needs a reason. One rule for the server, which refuses without one, and
 * the screens, which ask only then. `due`: what the guest still owes (villa and spa) at check-out.
 */
export function stayStatusReason(
	stay: { stayStatus?: 'checked_in' | 'checked_out'; checkIn: string; checkOut: string }, next: 'checked_in' | 'checked_out', today: string, due = 0,
): 'balance' | 'timing' | null {
	if (next === 'checked_out' && due > 0) return 'balance';
	const usual = next === 'checked_in' ? stay.stayStatus !== 'checked_out' && today === stay.checkIn : stay.stayStatus === 'checked_in' && today === stay.checkOut;
	return usual ? null : 'timing';
}
