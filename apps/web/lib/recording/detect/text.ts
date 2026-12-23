export type Rect = { x: number; y: number; width: number; height: number };
// A word read off a frame, in pixels of the frame.
export type Word = Rect & { text: string };
// Words that belong together: a column, a label, a button.
export type Segment = Rect & {
  text: string;
  words: Word[];
  // Where each word starts in `text`.
  starts: number[];
};
export type Line = Segment[];

// A gap this many times the height of the text starts another segment.
const COLUMN_GAP = 1.8;

export function unionRect(rects: readonly Rect[]): Rect {
  const x = Math.min(...rects.map((r) => r.x));
  const y = Math.min(...rects.map((r) => r.y));
  return {
    x,
    y,
    width: Math.max(...rects.map((r) => r.x + r.width)) - x,
    height: Math.max(...rects.map((r) => r.y + r.height)) - y,
  };
}

export const overlapArea = (a: Rect, b: Rect): number =>
  Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)) *
  Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y));

// Part of `inner` that `outer` covers.
export const coverage = (outer: Rect, inner: Rect): number =>
  overlapArea(outer, inner) / Math.max(1e-9, inner.width * inner.height);

export const growRect = (r: Rect, dx: number, dy: number): Rect => ({
  x: r.x - dx,
  y: r.y - dy,
  width: r.width + 2 * dx,
  height: r.height + 2 * dy,
});

const middle = (r: Rect): number => r.y + r.height / 2;

const median = (values: number[]): number =>
  values.toSorted((a, b) => a - b)[values.length >> 1] ?? 0;

function toSegment(words: Word[]): Segment {
  const starts: number[] = [];
  let text = "";
  for (const word of words) {
    if (text) text += " ";
    starts.push(text.length);
    text += word.text;
  }
  return { ...unionRect(words), words, text, starts };
}

// Top to bottom, and left to right in a line.
export function toLines(words: readonly Word[]): Line[] {
  const rows: Word[][] = [];
  const real = words.filter((w) => w.text.trim() && w.height > 0);
  for (const word of real.toSorted((a, b) => middle(a) - middle(b))) {
    const row = rows.findLast((r) => {
      const last = r.at(-1)!;
      const reach = Math.max(last.height, word.height) / 2;
      return Math.abs(middle(last) - middle(word)) < reach;
    });
    if (row) row.push(word);
    else rows.push([word]);
  }
  return rows.map((row) => {
    const sorted = row.toSorted((a, b) => a.x - b.x);
    const height = median(sorted.map((w) => w.height));
    // A word can be said to reach over the ones after it.
    const apart = sorted.map((word, i) => {
      const next = sorted[i + 1];
      const isOver = next && next.x > word.x && next.x < word.x + word.width;
      return isOver ? { ...word, width: next.x - word.x } : word;
    });
    const groups: Word[][] = [];
    for (const word of apart) {
      const last = groups.at(-1)?.at(-1);
      const gap = last ? word.x - (last.x + last.width) : Infinity;
      if (gap > COLUMN_GAP * height) groups.push([word]);
      else groups.at(-1)!.push(word);
    }
    return groups.map(toSegment);
  });
}

// Where characters `from` to `to` of the segment are, by even widths in a word.
export function rectOfChars(segment: Segment, from: number, to: number): Rect {
  const parts: Rect[] = [];
  segment.words.forEach((word, i) => {
    const length = word.text.length;
    const start = Math.max(0, from - segment.starts[i]!);
    const end = Math.min(length, to - segment.starts[i]!);
    if (end <= start) return;
    // One more character than asked, since letters are not all as wide.
    const left = start === 0 ? 0 : start - 1;
    const right = end === length ? length : end + 1;
    parts.push({
      ...word,
      x: word.x + (word.width * left) / length,
      width: (word.width * (right - left)) / length,
    });
  });
  return parts.length > 0 ? unionRect(parts) : segment;
}
