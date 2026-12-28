import type { Play } from "./plays";
import { BIG_SWEEP } from "./director";

/** A line of commentary before it is put into words: a message and what fills it. */
export type Call =
  | { key: "commentary_start" }
  | { key: "commentary_open" | "commentary_sweep" | "commentary_take"; name: string; count: number }
  | { key: "commentary_count"; name: string; count: number }
  | { key: "commentary_open_one" | "commentary_void" | "commentary_pass"; name: string }
  | { key: "commentary_timeout" | "commentary_lead"; name: string }
  | { key: "commentary_level" | "commentary_draw" | "commentary_complete"; score: number }
  | { key: "commentary_win"; name: string; score: number };

/** What a commentator says about a play, and how much it matters beside other plays. */
export function call(
  play: Play,
  name: (player: number) => string,
  cellCount: number,
): { call: Call; priority: number } {
  switch (play.kind) {
    case "start":
      return { call: { key: "commentary_start" }, priority: 2 };
    case "void":
      return { call: { key: "commentary_void", name: name(play.player) }, priority: 4 };
    case "pass":
      return { call: { key: "commentary_pass", name: name(play.player) }, priority: 0 };
    case "timeout":
      return { call: { key: "commentary_timeout", name: name(play.player) }, priority: 1 };
    case "lead":
      return { call: { key: "commentary_lead", name: name(play.player) }, priority: 3 };
    case "level":
      return { call: { key: "commentary_level", score: play.score }, priority: 3 };
    case "finish":
      return {
        call:
          play.winner !== null
            ? { key: "commentary_win", name: name(play.winner), score: play.score }
            : { key: play.team ? "commentary_complete" : "commentary_draw", score: play.score },
        priority: 5,
      };
    case "open": {
      const who = name(play.player);
      const count = play.cells.length;
      if (count === 1)
        return {
          call: play.count
            ? { key: "commentary_count", name: who, count: play.count }
            : { key: "commentary_open_one", name: who },
          priority: 1,
        };
      if (count >= BIG_SWEEP * cellCount)
        return { call: { key: "commentary_sweep", name: who, count }, priority: 2 };
      return {
        call: { key: play.claimed > 0 ? "commentary_take" : "commentary_open", name: who, count },
        priority: 1,
      };
    }
  }
}

/** A line is on screen at least this long, in milliseconds. */
export const MIN_READ = 2200;
/** And this long for each character beyond that. */
export const READ_PER_CHARACTER = 70;
/** A line that has waited this long for its turn is about old news and is dropped. */
export const STALE = 4000;

interface Line {
  text: string;
  /** What is read aloud, where it differs from the caption. */
  speech?: string;
  priority: number;
}
/** One line at a time: the caption on screen, which is also the line being spoken. */
export class Booth {
  private waiting: (Line & { since: number })[] = [];
  private showing?: Line & { until: number };

  say(lines: Line[], now: number) {
    for (const line of lines) this.waiting.push({ ...line, since: now });
  }
  clear() {
    this.waiting = [];
    this.showing = undefined;
  }
  /** The line for `now`. `began` is true the one time a line is first returned. */
  line(now: number): { text: string; speech: string; began: boolean } | undefined {
    this.waiting = this.waiting.filter((line) => now - line.since < STALE);
    // The most important waiting line goes first; among equals, the oldest.
    const next = this.waiting.reduce<(Line & { since: number }) | undefined>(
      (best, line) => (!best || line.priority > best.priority ? line : best),
      undefined,
    );
    if (this.showing && now >= this.showing.until) this.showing = undefined;
    if (next && (!this.showing || next.priority > this.showing.priority)) {
      this.waiting.splice(this.waiting.indexOf(next), 1);
      this.showing = {
        ...next,
        until: now + Math.max(MIN_READ, next.text.length * READ_PER_CHARACTER),
      };
      return { text: next.text, speech: next.speech ?? next.text, began: true };
    }
    return (
      this.showing && {
        text: this.showing.text,
        speech: this.showing.speech ?? this.showing.text,
        began: false,
      }
    );
  }
}
