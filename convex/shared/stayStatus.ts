/**
 * When recording check-in or check-out needs a reason. One rule for the server, which refuses without one, and
 * the screens, which ask only then. `due`: what the guest still owes (villa and spa) at check-out, without
 * visits still booked. `unmarked`: whether one of those has started, so nobody said yet if it was done or a no-show.
 * `lateDay`: lateArrivalDay, so last night's guest checks in without a reason until 06:00.
 */
export function stayStatusReason(
	stay: { stayStatus?: 'checked_in' | 'checked_out'; checkIn: string; checkOut: string }, next: 'checked_in' | 'checked_out', today: string, due = 0, unmarked = false, lateDay = today,
): 'balance' | 'visit' | 'timing' | null {
	if (next === 'checked_out' && due > 0) return 'balance';
	if (next === 'checked_out' && unmarked) return 'visit';
	const usual = next === 'checked_in' ? stay.stayStatus !== 'checked_out' && (today === stay.checkIn || lateDay === stay.checkIn) : stay.stayStatus === 'checked_in' && today === stay.checkOut;
	return usual ? null : 'timing';
}
