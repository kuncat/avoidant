/** How the commentator says each player's name. A name read whole can run to a dozen
 * syllables of digits ("anita82593"), so a player is spoken of by the first word of the name,
 * two letters or more, without its digits. Players whose words sound the same are told apart
 * by the fewest closing digits of their names that differ, or by seat when digits cannot. A
 * name with no such word is its seat: `numbered(seat)`, seats counted from one. */
export function spokenNames(
  names: readonly (string | undefined)[],
  numbered: (seat: number) => string,
): string[] {
  const key = names.map((name) => name ?? "").join("\n");
  if (cached?.key === key && cached.numbered === numbered) return cached.spoken;
  const words = names.map(word);
  const digits = names.map((name) => (name ?? "").replace(/\P{Nd}/gu, ""));
  const spoken = words.map((own, seat) => {
    if (!own) return numbered(seat + 1);
    const same = words.flatMap((other, i) => (sounds(other) === sounds(own) ? [i] : []));
    if (same.length === 1) return own;
    const longest = Math.min(...same.map((i) => digits[i].length));
    for (let length = 1; length <= longest; length++) {
      const endings = same.map((i) => digits[i].slice(-length));
      if (new Set(endings).size === same.length) return `${own} ${digits[seat].slice(-length)}`;
    }
    return `${own} ${seat + 1}`;
  });
  cached = { key, numbered, spoken };
  return spoken;
}
// A match's names change only as players join or rename, and every play asks for them.
let cached: { key: string; numbered: (seat: number) => string; spoken: string[] } | undefined;

const sounds = (word: string | undefined) => word?.toLowerCase();

function word(name: string | undefined): string | undefined {
  const found = (name ?? "").match(/[\p{L}\p{M}]+/gu)?.find((part) => [...part].length >= 2);
  if (!found) return undefined;
  // A speech engine spells out a word in capitals letter by letter.
  return found === found.toUpperCase() && found !== found.toLowerCase()
    ? found[0] + found.slice(1).toLowerCase()
    : found;
}
