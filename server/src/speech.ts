import en from "../../messages/en.json";
import bn from "../../messages/bn.json";
import { spokenNames } from "../../src/lib/stage/spoken-names";
/** Only localized commentary templates and the room's own spoken names may incur synthesis. */
export function commentaryAllowed(
  input: { text: string; locale: string },
  players: { name?: string }[],
  cells: number,
): boolean {
  if (!["en", "bn"].includes(input.locale) || typeof input.text !== "string") return false;
  const messages = input.locale === "en" ? en : bn;
  const names = spokenNames(
    players.map((p) => p.name),
    (seat) => messages.spoken_player.replace("{number}", seat.toLocaleString(input.locale)),
  );
  const escape = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  for (const [key, template] of Object.entries(messages)) {
    if (!key.startsWith("commentary_") || typeof template !== "string") continue;
    for (const name of template.includes("{name}") ? names : [""]) {
      const pattern = template
        .split(/(\{name\}|\{count\}|\{score\})/)
        .map((part) =>
          part === "{name}"
            ? escape(name)
            : part === "{count}" || part === "{score}"
              ? "([0-9০-৯,]+)"
              : escape(part),
        )
        .join("");
      const match = new RegExp(`^${pattern}$`).exec(input.text);
      if (!match) continue;
      if (
        match.slice(1).every((value) => {
          const number = Number(
            value
              .replace(/[০-৯]/g, (digit) => String(digit.charCodeAt(0) - 0x09e6))
              .replaceAll(",", ""),
          );
          return (
            Number.isSafeInteger(number) &&
            number >= 0 &&
            number <= cells &&
            number.toLocaleString(input.locale) === value
          );
        })
      )
        return true;
    }
  }
  return false;
}
