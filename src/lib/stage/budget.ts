/** Triangles a shared screen draws its map with. Measured on the Google TV Streamer at
 * 1920 by 1080: about 30,000 hold 60 frames a second, 120,000 about 40, 480,000 about 17. */
export const STAGE_TRIANGLES = 40_000;
/** The finest cut the map generator makes by default: each fan triangle of a cell in 4 by 4. */
export const FINEST = 4;
/** A cell is a fan of about six triangles before its surface is cut finer. */
const FAN = 6;

/** How finely a shared screen cuts each cell's surface, so the whole map stays in budget.
 * Maps too large for even the coarsest cut are drawn at the coarsest. */
export function stageSubdivisions(cells: number): number {
  const fit = Math.floor(Math.sqrt(STAGE_TRIANGLES / (FAN * Math.max(1, cells))));
  return Math.max(1, Math.min(FINEST, fit));
}
