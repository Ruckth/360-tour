// Independent capacity oracle: enumerate the distinct seat balances after each whole party.
export function canFitParties(parties, seats, queue) {
  if (!parties.every(guests => seats.some(left => left >= guests))) return false;
  if (queue !== 'off') return true;
  if (parties.reduce((sum, n) => sum + n, 0) > seats.reduce((sum, n) => sum + n, 0)) return false;
  let reachable = [seats];
  for (const guests of parties) {
    const next = new Map();
    for (const free of reachable) for (const [i, left] of free.entries()) {
      if (left < guests) continue;
      const rest = free.toSpliced(i, 1, left - guests).sort((a, b) => a - b);
      next.set(rest.join(','), rest);
    }
    if (!next.size) return false;
    reachable = [...next.values()];
  }
  return true;
}

export function arrivalPlacement(rule, left, limit, waiting, guests) {
  if (guests > limit) return 'blocked';
  if (waiting) return rule === 'off' ? 'priority' : 'queue';
  if (rule === 'arrival') return 'queue';
  if (guests <= left) return 'seat';
  return rule === 'full' ? 'queue' : 'blocked';
}

export function guestTicketPhase(status, now, end, expiry) {
  if (status === 'booked' && now >= expiry) return 'expired';
  if (now < end) return status;
  return {booked: 'missed', queued: 'closed', 'checked-in': 'completed'}[status] ?? status;
}
