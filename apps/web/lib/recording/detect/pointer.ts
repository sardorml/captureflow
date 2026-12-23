import { changedParts, type Pointer } from "./highlight-items";
import { changedTiles, countChanged, type Look } from "./pages";

// More tiles than a pointer leaves and arrives on.
const MOST_TILES = 12;
const MOVED = 4;
const FAR = 400;

/*
 * Where the pointer comes to be, from what little changes between two frames.
 * Recordings do not say, and something that blinks in place is not one.
 */
export function createPointerTrack(): {
  moves: Pointer[];
  push: (ms: number, look: Look) => void;
} {
  const moves: Pointer[] = [];
  let before: Look | null = null;
  let last: { x: number; y: number } | null = null;
  let streak = 0;
  return {
    moves,
    push: (ms, look) => {
      const prev = before;
      before = look;
      if (!prev) return;
      const count = countChanged(changedTiles(prev, look));
      if (count === 0 || count > MOST_TILES) return;
      const centers = changedParts(prev, look).map((part) => ({
        x: part.x + part.width / 2,
        y: part.y + part.height / 2,
      }));
      if (centers.length > 2) return;
      const from = last;
      const away = (p: { x: number; y: number }): number =>
        from ? Math.hypot(p.x - from.x, p.y - from.y) : 0;
      const to = centers.toSorted((a, b) => away(b) - away(a))[0]!;
      const gone = away(to);
      last = to;
      streak = gone >= MOVED && gone < FAR ? streak + 1 : 0;
      if (streak >= 2) moves.push({ ms, ...to });
    },
  };
}
