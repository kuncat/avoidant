import { describe, expect, it } from "vitest";
import { spokenNames } from "./spoken-names";

const numbered = (seat: number) => `Player ${seat}`;
const said = (...names: (string | undefined)[]) => spokenNames(names, numbered);

describe("how the commentator says a player's name", () => {
  it("says the first word of a name and leaves its digits out", () => {
    // "anita82593" read whole is about eighteen syllables; "anita" is three.
    expect(said("anita82593", "Ben")).toEqual(["anita", "Ben"]);
    expect(said("john_smith99", "mary.jane", "Li Wei")).toEqual(["john", "mary", "Li"]);
  });

  it("skips a lone letter for the first word of two letters or more", () => {
    expect(said("x_dragon_x", "Al")).toEqual(["dragon", "Al"]);
  });

  it("keeps words in any script, with their marks", () => {
    expect(said("অনিতা৪২", "José_77", "小明2008")).toEqual(["অনিতা", "José", "小明"]);
  });

  it("writes a name typed in capitals as a word, so it is not spelled out letter by letter", () => {
    expect(said("ANITA82593", "DJ_Kool")).toEqual(["Anita", "Dj"]);
  });

  it("tells players with the same word apart by the fewest closing digits that differ", () => {
    expect(said("anita82593", "anita82511", "Ben")).toEqual(["anita 3", "anita 1", "Ben"]);
    expect(said("anita82593", "anita82513")).toEqual(["anita 93", "anita 13"]);
    expect(said("anita1", "anita2")).toEqual(["anita 1", "anita 2"]);
    // Case does not tell two names apart when spoken.
    expect(said("Anita7", "anita8")).toEqual(["Anita 7", "anita 8"]);
  });

  it("uses seat numbers when digits cannot tell the same word apart", () => {
    expect(said("anita", "anita82593", "Ben")).toEqual(["anita 1", "anita 2", "Ben"]);
    expect(said("anita5", "Ben", "anita5")).toEqual(["anita 1", "Ben", "anita 3"]);
  });

  it("calls a player without a sayable word by seat", () => {
    expect(said("82593", undefined, "", "x")).toEqual([
      "Player 1",
      "Player 2",
      "Player 3",
      "Player 4",
    ]);
  });

  it("gives every player a different spoken name", () => {
    const names = ["anita82593", "anita82511", "anita", "ANITA", "82593", undefined, "Ben", "ben2"];
    const spoken = said(...names).map((name) => name.toLowerCase());
    expect(new Set(spoken).size).toBe(names.length);
  });

  it("answers the same list from its cache", () => {
    const names = ["anita82593", "Ben"];
    expect(spokenNames(names, numbered)).toBe(spokenNames([...names], numbered));
  });
});
