import en from "../../messages/en.json";
import bn from "../../messages/bn.json";
import { spokenNames } from "../../src/lib/stage/spoken-names";
// Released clients keep these captions until their app update arrives. Accept their speech
// with the same name/number validation; new clients generate only the current catalog.
const releasedTemplates = {
  en: {
    play: [
      "We're under way.",
      "{name} takes {count} cells.",
      "{name} clears {count} cells in one move.",
      "{name} finds a {count}.",
      "Scores level at {score}.",
    ],
    result: ["It ends level at {score}.", "Session over. {score} points."],
  },
  bn: {
    play: ["স্কোর সমান, {score}।", "{name} এক চালে {count}টি সেল খুলেছেন।"],
    result: ["{score}-এ সমতায় শেষ।", "সেশন শেষ। {score} পয়েন্ট।"],
  },
};
/** The lines that call a result: all a finished match has left to say. */
const results = ["commentary_win", "commentary_draw", "commentary_complete"];
/**
 * Only localized commentary templates and the room's own spoken names may incur synthesis.
 * A finished match is allowed its result and nothing else.
 */
export function commentaryAllowed(
  input: { text: string; locale: string },
  players: { name?: string; score: number }[],
  cells: number,
  finished: boolean,
): boolean {
  if (!["en", "bn"].includes(input.locale) || typeof input.text !== "string") return false;
  const messages = input.locale === "en" ? en : bn;
  const names = spokenNames(
    players.map((p) => p.name),
    (seat) => messages.spoken_player.replace("{number}", seat.toLocaleString(input.locale)),
  );
  const teamScore = players.reduce((sum, player) => sum + player.score, 0);
  const escape = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const released = releasedTemplates[input.locale as keyof typeof releasedTemplates];
  const templates = [
    ...Object.entries(messages)
      .filter(([key]) => (finished ? results.includes(key) : key.startsWith("commentary_")))
      .map(([, text]) => text),
    ...(finished ? [] : released.play),
    ...released.result,
  ];
  for (const template of templates) {
    if (typeof template !== "string") continue;
    for (const name of template.includes("{name}") ? names : [""]) {
      const pattern = template
        .split(/(\{name\}|\{count\}|\{score\})/)
        .map((part) =>
          part === "{name}"
            ? escape(name)
            : part === "{count}"
              ? "([0-9০-৯,]+)"
              : part === "{score}"
                ? "(-?[0-9০-৯,]+)"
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
            (number >= 0 || number === teamScore) &&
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
