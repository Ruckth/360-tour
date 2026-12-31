const TITLE = /^(?:khun|k|mr|mrs|ms|miss|mx|dr|คุณ|นาย|นาง|นางสาว)\.?$/i;

/** What to call somebody in a few letters: the first name, with the title when they gave one ("Mali", "Khun Mali"). */
export function shortName(name: string) {
  const [first = "", second] = name.trim().split(/\s+/);
  return second && TITLE.test(first) ? `${first} ${second}` : first;
}
