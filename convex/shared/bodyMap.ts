/**
 * The body map's parts and their words. One list for the picture, the list, last visits, summaries
 * and Compare, and for the server's check. `L`/`R` are the customer's own left and right.
 */
export type BodySide = 'back' | 'front';
export type BodyMark = 'focus' | 'avoid';
export type BodySpot = { side: BodySide; zone: string; mark: BodyMark };

/** Head to toe. A part with `true` has a left and a right one. */
const PARTS: readonly [part: string, paired: boolean, back: string, front: string][] = [
  ['neck', false, 'Neck', 'Front of neck'],
  ['sho', true, 'shoulder', 'front of shoulder'],
  ['top', false, 'Upper back', 'Chest'],
  ['uarm', true, 'upper arm', 'front of upper arm'],
  ['low', false, 'Lower back', 'Belly'],
  ['farm', true, 'forearm', 'inner forearm'],
  ['hand', true, 'hand', 'palm'],
  ['hip', false, 'Hips', 'Front of hips'],
  ['thigh', true, 'back of thigh', 'thigh'],
  ['knee', true, 'back of knee', 'knee'],
  ['calf', true, 'calf', 'shin'],
  ['foot', true, 'heel', 'foot'],
];

const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** Every part of one side, head to toe, with the id that is stored and its name. */
export const BODY_ZONES: Record<BodySide, readonly { zone: string; name: string }[]> = (() => {
  const of = (side: BodySide) => PARTS.flatMap(([part, paired, back, front]) => {
    const name = side === 'back' ? back : front;
    return paired ? (['L', 'R'] as const).map(hand => ({ zone: `${part}-${hand}`, name: `${hand === 'L' ? 'Left' : 'Right'} ${name}` })) : [{ zone: part, name: capital(name) }];
  });
  return { back: of('back'), front: of('front') };
})();

const SIDES: readonly BodySide[] = ['back', 'front'];
const rank = new Map(SIDES.flatMap((side, index) => BODY_ZONES[side].map(({ zone }, place) => [`${side}:${zone}`, index * 100 + place] as const)));

export const isBodyZone = (side: BodySide, zone: string) => rank.has(`${side}:${zone}`);
export const zoneName = (side: BodySide, zone: string) => BODY_ZONES[side].find(item => item.zone === zone)?.name ?? 'Body part';
/** Back before front, head to toe: how spots are stored and read. */
export const sortSpots = <T extends Pick<BodySpot, 'side' | 'zone'>>(spots: readonly T[]): T[] =>
  [...spots].sort((a, b) => (rank.get(`${a.side}:${a.zone}`) ?? 0) - (rank.get(`${b.side}:${b.zone}`) ?? 0));

/** "Lower back, left shoulder" for the spots with this mark; empty when there are none. */
export function spotWords(spots: readonly BodySpot[], mark: BodyMark): string {
  return sortSpots(spots.filter(spot => spot.mark === mark))
    .map((spot, index) => index ? zoneName(spot.side, spot.zone).toLowerCase() : zoneName(spot.side, spot.zone)).join(', ');
}
