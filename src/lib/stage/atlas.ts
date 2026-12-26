/** Side of one territory pattern tile, in screen pixels: the patterns are drawn pixel for pixel. */
export const PATTERN_TILE = 24;
/** Tile 0 is blank (no owner); tiles 1 to 8 are the player slots' patterns. */
export const PATTERN_TILES = 9;

const fract = (x: number) => x - Math.floor(x);
const smoothstep = (a: number, b: number, x: number) => {
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};
/** A soft line where `x` crosses half a whole number. */
function stripe(x: number) {
  const d = Math.abs(fract(x) - 0.5);
  return 1 - smoothstep(0.1, 0.1 + 1 / 12, d);
}
/** The same eight motifs the phone's shader works out for every pixel, one per player slot. */
function motif(owner: number, x: number, y: number): number {
  switch (owner) {
    case 1:
      return stripe(x + y);
    case 2:
      return 1 - smoothstep(0.14, 0.23, Math.hypot(fract(x) - 0.5, fract(y) - 0.5));
    case 3:
      return Math.max(stripe(x + y), stripe(x - y));
    case 4:
      return stripe(y) * (fract(x * 0.5) >= 0.35 ? 1 : 0);
    case 5:
      return stripe(y + Math.abs(fract(x * 0.5) - 0.5) * 2);
    case 6:
      return Math.max(stripe(x), stripe(y));
    case 7:
      return (
        1 - smoothstep(0.035, 0.11, Math.abs(Math.hypot(fract(x) - 0.5, fract(y) - 0.5) - 0.3))
      );
    case 8:
      return stripe(y + Math.sin(x * Math.PI) * 0.3);
    default:
      return 0;
  }
}
/** One byte a pixel, `PATTERN_TILES` tiles side by side: how strongly the pattern darkens. */
export function patternAtlas(): { data: Uint8Array; width: number; height: number } {
  const width = PATTERN_TILE * PATTERN_TILES;
  const data = new Uint8Array(width * PATTERN_TILE);
  for (let owner = 0; owner < PATTERN_TILES; owner++)
    for (let y = 0; y < PATTERN_TILE; y++)
      for (let x = 0; x < PATTERN_TILE; x++)
        // Two periods of 12 pixels a tile, sampled at pixel centers.
        data[y * width + owner * PATTERN_TILE + x] = Math.round(
          255 * motif(owner, (x + 0.5) / 12, (y + 0.5) / 12),
        );
  return { data, width, height: PATTERN_TILE };
}

/** Side of one void count in the label atlas, in pixels. */
export const GLYPH_TILE = 128;
export const GLYPHS = 9;
/** The color of each void count, by count. */
export const LABEL_COLORS = [
  "#0f172a",
  "#1d4ed8",
  "#15803d",
  "#b91c1c",
  "#1e3a8a",
  "#7c2d12",
  "#0e7490",
  "#111827",
  "#374151",
];
/** The counts 0 to 8 drawn once, side by side, in the locale's digits. */
export function glyphAtlas(font: string, locale: string): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  canvas.width = GLYPH_TILE * GLYPHS;
  canvas.height = GLYPH_TILE;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("No 2D canvas for the void counts");
  context.font = `700 ${GLYPH_TILE * 0.72}px "${font}"`;
  context.textAlign = "center";
  context.textBaseline = "middle";
  context.lineJoin = "round";
  for (let count = 0; count < GLYPHS; count++) {
    const text = count.toLocaleString(locale);
    const x = GLYPH_TILE * (count + 0.5);
    const y = GLYPH_TILE * 0.54;
    context.lineWidth = GLYPH_TILE * 0.14;
    context.strokeStyle = "#f8fafc";
    context.strokeText(text, x, y);
    context.fillStyle = LABEL_COLORS[count];
    context.fillText(text, x, y);
  }
  return canvas;
}
