/**
 * When recording check-in or check-out needs a reason. One rule for the server, which refuses without one, and
 * the screens (stay sheet and visit page), which ask only then. `due`: what the guest still owes (villa and spa) at check-out, without
 * visits still booked. `unmarked`: whether one of those has started, so nobody said yet if it was done or a no-show. `uncounted`: whether
 * the stay has more visits or open bills than `due` was counted from.
 * `day`: the hotel's calendar day today (resortTodayIso) and the one late arrivals belong to (lateArrivalDay), so
 * last night's guest checks in without a reason until 06:00.
 */
export function stayStatusReason(
	stay: { stayStatus?: 'checked_in' | 'checked_out'; checkIn: string; checkOut: string }, next: 'checked_in' | 'checked_out', day: { today: string; lateDay: string }, due = 0, unmarked = false, uncounted = false,
): 'balance' | 'visit' | 'uncounted' | 'timing' | null {
	if (next === 'checked_out' && due > 0) return 'balance';
	if (next === 'checked_out' && unmarked) return 'visit';
	if (next === 'checked_out' && uncounted) return 'uncounted';
	const usual = next === 'checked_in' ? stay.stayStatus !== 'checked_out' && (day.today === stay.checkIn || day.lateDay === stay.checkIn) : stay.stayStatus === 'checked_in' && day.today === stay.checkOut;
	return usual ? null : 'timing';
}
