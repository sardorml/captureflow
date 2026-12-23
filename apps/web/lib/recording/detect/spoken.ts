import type { TranscriptSegment } from "@/lib/recording/types";
import { findSensitive } from "./sensitive";
import { toLines } from "./text";
import { SENSITIVE_TYPES, type SensitiveType } from "./types";

export type SpokenItem = { type: SensitiveType; startMs: number };

const DIGITS: Record<string, string> = {
  zero: "0",
  oh: "0",
  one: "1",
  two: "2",
  three: "3",
  four: "4",
  five: "5",
  six: "6",
  seven: "7",
  eight: "8",
  nine: "9",
};
// What a speaker calls the thing on screen.
const NAMES: Record<SensitiveType, RegExp> = {
  email: /\be-?mail/i,
  phone: /\b(?:phone|mobile|cell) ?(?:number)?\b/i,
  card: /\b(?:credit|debit|bank|payment) card|\bcard number/i,
  bank: /\baccount number|\brouting number|\biban\b|\bbank details/i,
  key: /\b(?:api|secret|private|access) (?:key|token)|\btoken\b|\bcredentials?\b/i,
  password: /\bpassword|\bpasscode|\bpin code/i,
  address: /\b(?:home|street|shipping|billing|my) address/i,
  id: /\bsocial security|\bpassport|\bdriver'?s licen[cs]e|\bid number/i,
};
const PHONE_DIGITS = 7;

// "four one five" and "4 1 5" as 415.
export function joinSpokenDigits(text: string): string {
  return text
    .replace(/[\p{L}']+/gu, (word) => DIGITS[word.toLowerCase()] ?? word)
    .replace(/(?<=\d)[,.\s-]+(?=\d)/g, "");
}

// What was said out loud, which nothing drawn on the picture can hide.
export function findSpoken(
  segments: readonly TranscriptSegment[],
): SpokenItem[] {
  const found: SpokenItem[] = [];
  for (const { text, startMs } of segments) {
    const said = text
      .replace(/\s+at\s+(?=[\w-]+\s+(?:dot|\.)\s)/gi, "@")
      .replace(/\s+dot\s+/gi, ".");
    const word = { text: said, x: 0, y: 0, width: said.length, height: 1 };
    const types = new Set(
      findSensitive(toLines([word]))
        .filter(({ sure }) => sure)
        .map(({ type }) => type),
    );
    const longest = Math.max(
      0,
      ...(joinSpokenDigits(said).match(/\d+/g) ?? []).map((d) => d.length),
    );
    if (types.size === 0 && longest >= PHONE_DIGITS) {
      types.add(
        SENSITIVE_TYPES.find((type) => NAMES[type].test(said)) ??
          (longest >= 13 ? "card" : "phone"),
      );
    }
    if (/\bpass(?:word|code) is\s+\S+/i.test(said)) types.add("password");
    for (const type of types) found.push({ type, startMs });
  }
  return found;
}

export type SpokenCue = { type: SensitiveType; startMs: number; endMs: number };

// When something private is talked about, as in "here is my API key".
export function spokenCues(
  segments: readonly TranscriptSegment[],
): SpokenCue[] {
  return segments.flatMap(({ text, startMs, endMs }) =>
    SENSITIVE_TYPES.filter((type) => NAMES[type].test(text)).map((type) => ({
      type,
      startMs,
      endMs,
    })),
  );
}
