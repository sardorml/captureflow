/*
 * Follows a box of a screen recording from one frame to the next, from the
 * pixels alone. What it was drawn on nearly always belongs to the page, so the
 * box is fixed to a place on the page and goes wherever that goes, seen or not.
 * Only what it was drawn on, plainly recognised, moves it off that place: it
 * may stand still over the page like a header, or slide by itself.
 */

import {
  add,
  cutPatch,
  findAnywhere,
  sameDetail,
  sameLevels,
  snap,
  type Box,
  type Match,
  type Patch,
  type Point,
  type Scene,
} from "./frames";
import { createPageTrack, pageBetween, type PagePlace } from "./page-track";

export type FollowStep = Point & { lost: boolean };

// Part of the frame's width around a box that helps to recognise it.
const AROUND = 0.06;
// How far off its place, in pixels, what the box shows is looked for.
const REACH = 3;
// Correlation from which it is there, and from which that is beyond doubt.
const THERE = 0.8;
const SURE = 0.92;
const NOT_THERE = 0.6;
// A small correction has to match this much better than the page's own place.
const BETTER = 0.05;
const SAME_DETAIL = 0.85;
const SLIDES_BY = 5;
const MIN_IN_VIEW = 0.9;
// Page motion, in pixels, that tells standing still from going along.
const APART = 4;
const DECIDED = 0.3;
const FIND_EVERY = 3;
// Steps that later frames may still change, so long clips do not wait for the end.
const MAX_OPEN = 45;

type Kind = "page" | "still";
type Known = { index: number; at: Point; page: PagePlace; scene: Scene };

const minus = (a: Point, b: Point): Point => ({ x: a.x - b.x, y: a.y - b.y });
const size = (p: Point): number => Math.hypot(p.x, p.y);

/*
 * Keeps where the box is in one frame after another, the first included.
 * `settled` is how many steps from the start later frames do not change.
 */
export function followBox(
  first: Scene,
  box: Box,
): {
  steps: readonly FollowStep[];
  push: (scene: Scene) => void;
  settled: () => number;
} {
  const { width, height } = first.full;
  const alone = cutPatch(first.full, box, 0);
  // Too plain by itself, it is known by what is around it.
  const drawn = alone ?? cutPatch(first.full, box, width * AROUND);
  const track = createPageTrack(first);
  const steps: FollowStep[] = [{ x: box.x, y: box.y, lost: false }];
  const pages: PagePlace[] = [track.start];
  let kind: Kind | null = drawn ? null : "page";
  let votes = 0;
  // Slides over the page by itself, `drift` a frame.
  let slides = false;
  let drift: Point = { x: 0, y: 0 };
  let slid: Point = drift;
  // The last step the box was sure to be where it is.
  let known: Known = {
    index: 0,
    at: steps[0]!,
    page: track.start,
    scene: first,
  };
  // The same on pages that were left and are not connected to this one.
  const elsewhere: Known[] = [];
  let openFrom: number | null = null;

  const inView = (at: Point): number => {
    const w = Math.min(width, at.x + box.width) - Math.max(0, at.x);
    const h = Math.min(height, at.y + box.height) - Math.max(0, at.y);
    return w <= 0 || h <= 0 ? 0 : (w * h) / (box.width * box.height);
  };
  // What the box was drawn on, at or right beside a place. Null when too little
  // of the place is on screen to tell.
  const lookAt = (
    patch: Patch,
    scene: Scene,
    at: Point,
    reach = REACH,
  ): (Match & { exact: number }) | null => {
    if (inView(at) < MIN_IN_VIEW) return null;
    const exact = snap(patch, scene.full, at, 0)?.score ?? 0;
    const near = snap(patch, scene.full, at, reach);
    if (!near || !sameLevels(patch, scene.full, near)) {
      return { ...at, score: exact, exact };
    }
    return { ...near, exact };
  };

  // Whether the detail in the box is that of when it was last sure, to the pixel.
  // The edge of a header looks a lot like the edge of what goes under it.
  const isSame = (scene: Scene, at: Point): boolean => {
    const now = { ...box, x: at.x, y: at.y };
    const then = { ...box, x: known.at.x, y: known.at.y };
    return sameDetail(known.scene.full, then, scene.full, now) >= SAME_DETAIL;
  };

  // Whether what the box shows was already to be seen at a place before, as with
  // stripes. Finding it there again says nothing about how it moved.
  const wasThere = (patch: Patch, at: Point): boolean =>
    (snap(patch, known.scene.full, at, REACH)?.score ?? 0) >= NOT_THERE;

  const setKnown = (index: number, at: Point, scene: Scene): void => {
    const page = pages[index]!;
    if (!pageBetween(known.page, page)) elsewhere.push(known);
    known = { index, at, page, scene };
  };
  // Back on a page it was on before, that place on it counts again.
  const recall = (page: PagePlace): void => {
    if (pageBetween(known.page, page)) return;
    const at = elsewhere.findIndex((k) => pageBetween(k.page, page));
    if (at !== -1) [known] = elsewhere.splice(at, 1, known) as [Known];
  };
  // Steps from one on, again: as the box is now known to move, up to the last.
  const redo = (from: number): void => {
    for (let i = from; i < steps.length; i++) {
      const by = pageBetween(known.page, pages[i]!);
      if (kind === "still") steps[i] = { ...known.at, lost: false };
      else if (by) steps[i] = { ...add(known.at, by), lost: false };
    }
  };

  const place = (scene: Scene, index: number): FollowStep => {
    recall(pages[index]!);
    const { at, page } = known;
    const last = steps[index - 1]!;
    const by = pageBetween(page, pages[index]!);
    const gone = by && add(at, by);
    if (!drawn)
      return gone ? { ...gone, lost: false } : { ...last, lost: true };

    const isApart = !by || size(by) > APART;
    const go =
      gone && lookAt(drawn, scene, add(gone, drift), slides ? 6 : REACH);
    const stay = isApart ? lookAt(drawn, scene, at) : go;

    if (kind === null && by && isApart && (go || stay)) {
      openFrom ??= index;
      const goes = go?.score ?? 0;
      const isTelling = goes >= NOT_THERE || !wasThere(drawn, minus(at, by));
      const stands = isTelling ? (stay?.score ?? 0) : 0;
      if (Math.max(goes, stands) >= NOT_THERE) votes += goes - stands;
      // Not there any more, and too far gone to be seen where it went.
      else if (!go) votes = DECIDED;
      if (Math.abs(votes) >= DECIDED) {
        kind = votes > 0 ? "page" : "still";
        redo(known.index + 1);
        openFrom = null;
      }
    } else if (kind !== null && by && isApart) {
      // A header that sticks from here on, or lets go again.
      const [mine, other] = kind === "page" ? [go, stay] : [stay, go];
      const from = kind === "page" ? minus(at, by) : add(at, by);
      const isOther =
        (mine?.score ?? 0) < NOT_THERE && (other?.score ?? 0) >= SURE;
      if (isOther && isSame(scene, other!) && !wasThere(drawn, from)) {
        kind = kind === "page" ? "still" : "page";
        slides = false;
        redo(known.index + 1);
      }
    }

    if (kind === "still") {
      if (stay && stay.score >= THERE) {
        const to = stay.score - stay.exact > BETTER ? stay : at;
        const next = { x: to.x, y: to.y };
        setKnown(index, next, scene);
        return { ...next, lost: false };
      }
      // Something is over it, or it is gone: nothing here tells which.
      return { ...at, lost: true };
    }
    if (!gone) {
      // The page is not known here, but what the box shows may be.
      const isDue = (index - known.index) % FIND_EVERY === 1;
      const found =
        stay && stay.score >= SURE
          ? stay
          : isDue
            ? findAnywhere(drawn, scene)
            : null;
      if (!found) return { ...last, lost: true };
      const next = { x: found.x, y: found.y };
      setKnown(index, next, scene);
      return { ...next, lost: false };
    }
    if (go && go.score >= THERE) {
      const off = minus(go, gone);
      const isBetter = go.score >= SURE - 0.02 && go.score - go.exact > BETTER;
      if (isBetter || slides) {
        slid = add(slid, off);
        if (size(slid) > SLIDES_BY) slides = true;
        const frames = index - known.index;
        if (slides) drift = { x: off.x / frames, y: off.y / frames };
        const next = { x: go.x, y: go.y };
        setKnown(index, next, scene);
        return { ...next, lost: false };
      }
      // Only what is there for certain counts as the place to go on from.
      if (kind) setKnown(index, gone, scene);
      return { ...gone, lost: false };
    }
    if (!slides) return { ...gone, lost: false };
    // What slides by itself is anywhere once it is not seen.
    drift = { x: 0, y: 0 };
    if (inView(gone) === 0) return { ...gone, lost: false };
    const isDue = !last.lost || (index - known.index) % FIND_EVERY === 0;
    const found = isDue ? findAnywhere(drawn, scene) : null;
    if (!found) return { ...gone, lost: true };
    const next = { x: found.x, y: found.y };
    setKnown(index, next, scene);
    return { ...next, lost: false };
  };

  // Once the page is recognised, so are the steps it was not known in.
  const mend = (): void => {
    if (openFrom === null || kind === null || steps.at(-1)!.lost) return;
    const last = steps.length - 1;
    for (let i = last - 1; i >= 0 && steps[i]!.lost; i--) {
      const by = pageBetween(pages[last]!, pages[i]!);
      if (!by || slides) break;
      const at = kind === "still" ? steps[last]! : add(steps[last]!, by);
      steps[i] = { x: at.x, y: at.y, lost: false };
    }
    openFrom = null;
  };

  return {
    steps,
    push: (scene) => {
      const index = steps.length;
      const last = steps[index - 1]!;
      pages.push(track.next(scene, { x: last.x, width: box.width }));
      steps.push(place(scene, index));
      if (steps[index]!.lost) openFrom ??= index;
      mend();
    },
    settled: () => Math.max(openFrom ?? steps.length, steps.length - MAX_OPEN),
  };
}
