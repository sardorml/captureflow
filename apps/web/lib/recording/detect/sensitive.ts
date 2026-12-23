import { rectOfChars, type Line, type Rect, type Segment } from "./text";
import type { SensitiveType } from "./types";

// `text` only tells one from another while looking; it is never kept or sent.
export type SensitiveHit = {
  type: SensitiveType;
  sure: boolean;
  text: string;
  rect: Rect;
};

type Found = { type: SensitiveType; sure: boolean; from: number; to: number };
type Check = (match: string) => boolean | null;
type Pattern = { type: SensitiveType; re: RegExp; check?: Check };

const digitsOf = (text: string): string => text.replace(/\D/g, "");

export function passesLuhn(digits: string): boolean {
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    let d = Number(digits[digits.length - 1 - i]);
    if (i % 2 === 1) d = d > 4 ? d * 2 - 9 : d * 2;
    sum += d;
  }
  return digits.length > 0 && sum % 10 === 0;
}

export function passesIban(text: string): boolean {
  const iban = text.replace(/[^A-Za-z0-9]/g, "").toUpperCase();
  const moved = iban.slice(4) + iban.slice(0, 4);
  let rest = 0;
  for (const char of moved) {
    const value = Number.parseInt(char, 36);
    rest = (rest * (value > 9 ? 100 : 10) + value) % 97;
  }
  return iban.length >= 15 && iban.length <= 34 && rest === 1;
}

// Upper and lower case and digits, mixed as in no word or file name.
function looksRandom(text: string): boolean {
  if (/[/\\]|\.\w{2,4}$/.test(text)) return false;
  const kinds = [/[a-z]/, /[A-Z]/, /\d/].filter((re) => re.test(text)).length;
  const turns = [...text].filter((c, i) => {
    const before = text[i - 1];
    return !!before && /\d/.test(c) !== /\d/.test(before);
  }).length;
  return kinds === 3 && turns >= 4;
}

const STREET =
  "street|st|road|rd|avenue|ave|lane|ln|drive|dr|boulevard|blvd|court|ct|way|place|pl|square|sq|terrace|parkway|pkwy|highway|hwy|close|crescent";

/*
 * True for certain, false for a maybe, null for neither. They allow for how text
 * is misread: © for @, and a space after a dot.
 */
const PATTERNS: readonly Pattern[] = [
  {
    type: "key",
    re: /\b[a-z][a-z0-9+]{2,}:\s?\/\/[^\s:/@]+:\s?[^\s@]+@[^\s]+(?:(?<=\.) [\w.:/-]+)*/gi,
  },
  {
    type: "email",
    re: /[\w%+-][\w.%+-]*(?:\s?@\s?|[©®])[\w-]+(?:\.\s?[\w-]+)*\.\s?(?:[a-z]{2,}|[A-Z]{2,})\b/g,
  },
  {
    type: "email",
    re: /\b[\w.+-]{3,}(?:gmail|outlook|hotmail|yahoo|icloud|proton)\.\s?(?:com|me)\b/gi,
    check: () => false,
  },
  {
    type: "key",
    re: /\b(?:[srp]k[_-](?:live|test|proj|ant|or)[_-]|gh[pousr]_|github_pat_|glpat-|xox[abeprs]-|npm_|hf_|whsec_|shpat_|sk-|SG\.|AIza|AKIA|ASIA)[\w.\-]{8,}(?: [\w-]{6,})*/g,
  },
  { type: "key", re: /\beyJ[\w-]{8,}\.[\w.\- ]{16,}/g },
  { type: "key", re: /-{2,}\s?BEGIN [A-Z ]*PRIVATE KEY.*/g },
  {
    type: "card",
    re: /\b\d(?:[ -]?\d){12,18}\b/g,
    check: (match) => {
      const digits = digitsOf(match);
      if (/^[2-6]/.test(digits) && passesLuhn(digits)) return true;
      return /^\d{4}([ -])\d{4}\1\d{4}\1\d{4}$/.test(match) ? false : null;
    },
  },
  {
    type: "bank",
    re: /\b[A-Z]{2}\d{2}(?:\s?[A-Z0-9]{4}){2,7}(?:\s?[A-Z0-9]{1,3})?\b/g,
    check: (match) =>
      passesIban(match) || (digitsOf(match).length > 10 ? false : null),
  },
  { type: "id", re: /\b\d{3}-\d{2}-\d{4}\b/g },
  {
    type: "phone",
    re: /(?:\+|\b00)\s?\d[\d\s().-]{6,18}\d\b/g,
    check: (match) => {
      const count = digitsOf(match).length;
      return count >= 8 && count <= 15 ? true : null;
    },
  },
  {
    type: "phone",
    re: /(?<![\d.,-])(?:1[ .-])?(?:\(\d{3}\)\s?|\d{3}[ .-])\d{3}[ .-]\d{4}\b(?![-.,]?\d)/g,
  },
  {
    type: "address",
    re: new RegExp(
      `\\b\\d{1,5}[A-Za-z]?,?\\s(?:[A-Z][\\w'’.-]*\\s){1,4}(?:${STREET})\\b\\.?(?:,?\\s(?:[A-Z][\\w.-]*|\\d[\\w-]{2,}))*`,
      "gi",
    ),
    check: (match) => {
      const street = new RegExp(
        `^\\d{1,5}[A-Za-z]?,? (?:[A-Z][\\w'’.-]* )+(?:${STREET})\\b`,
        "i",
      ).exec(match);
      const isNamed = /^\d+[A-Za-z]?,? [A-Z]/.test(match);
      if (!street || !isNamed) return null;
      return /\d/.test(match.slice(street[0].length));
    },
  },
  {
    type: "address",
    re: /\b[A-Z][a-z]+(?: [A-Z][a-z]+)*, [A-Z]{2} \d{5}(?:-\d{4})?\b/g,
  },
  {
    type: "key",
    re: /(?<![\w/.-])[A-Za-z0-9_-]{24,}(?![\w/-])/g,
    check: (match) => (looksRandom(match) ? false : null),
  },
];

type Label = {
  type: SensitiveType;
  re: RegExp;
  // Whether what stands next to the label is what it names.
  check: (value: string, isStated: boolean) => boolean | null;
};

const hasDigits =
  (min: number, max = 34) =>
  (value: string): boolean | null => {
    const count = digitsOf(value).length;
    return count >= min && count <= max ? true : null;
  };
const isMasked = (value: string): boolean => /^[•●*.·\-_xX\s]+$/.test(value);

// Longest first: a label ends its segment, or `:` or `=` follows it.
const LABELS: readonly Label[] = [
  {
    type: "password",
    re: /(?:pass(?:word|code|phrase|wd)|pwd|\bpin(?: code)?|\bone-time code|\bverification code|\brecovery code)$/i,
    check: (value, isStated) => {
      if (isMasked(value) || value.length < 4) return null;
      if (/\d|[^\w\s.,'’?…-]/.test(value) && !/\s\S+\s/.test(value)) {
        return true;
      }
      return isStated && !value.includes(" ") ? false : null;
    },
  },
  {
    type: "key",
    re: /(?:api[ _-]?(?:key|token|secret)|secret(?:[ _-]?(?:key|access[ _-]?key))?|access[ _-]?(?:key(?:[ _-]?id)?|token)|private[ _-]?key|client[ _-]?secret|(?:auth|bearer|refresh|session)[ _-]?token|_token|_key|\btoken|bearer)$/i,
    check: (value) => {
      const token = value.replace(/\s/g, "");
      if (isMasked(value) || token.length < 10) return null;
      if (/\s\S*\s\S*\s/.test(value)) return null;
      return /\d/.test(token) && /[a-z]/i.test(token) ? true : null;
    },
  },
  {
    type: "card",
    re: /(?:card (?:number|no\.?)|\bcvv|\bcvc|security code)$/i,
    check: (value) =>
      /^[\d •*-]+$/.test(value) ? hasDigits(3, 19)(value) : null,
  },
  {
    type: "bank",
    re: /(?:account (?:number|no\.?)|routing (?:number|no\.?)|sort code|\biban|\bswift(?:\/bic| code)?|\bbic)$/i,
    check: (value) =>
      hasDigits(5)(value) ?? (/^[A-Z]{6}[A-Z0-9]{2,5}$/.test(value) || null),
  },
  {
    type: "id",
    re: /(?:\bssn|social security(?: (?:number|no\.?))?|passport(?: (?:number|no\.?))?|(?:driver'?s?|driving) licen[cs]e(?: (?:number|no\.?))?|national (?:id|insurance)(?: (?:number|no\.?))?|\btax (?:id|number)|\bid number|\bein|date of birth|\bdob)$/i,
    check: hasDigits(4, 14),
  },
  {
    type: "phone",
    re: /(?:\bphone(?: number)?|\bmobile(?: number)?|\btel(?:ephone)?\.?|\bcell|whatsapp)$/i,
    check: (value) =>
      /^[\d\s()+.-]+$/.test(value) ? hasDigits(7, 15)(value) : null,
  },
  {
    type: "email",
    re: /\be-?mail(?: address)?$/i,
    check: (value) =>
      /^\S+\.\s?[a-z]{2,}$/i.test(value) && value.length > 7 ? true : null,
  },
  {
    type: "address",
    re: /(?:(?<!\b(?:ip|web|mac|email|e-mail|wallet) )\baddress(?: line \d)?|\bship(?:ping)? to|\bdeliver to|\bbill(?:ing)? to|\blives at)$/i,
    check: (value) =>
      /\d/.test(value) && /[a-z]{3}/i.test(value) && value.includes(" ")
        ? true
        : null,
  },
];

const labelOf = (text: string): Label | undefined =>
  LABELS.find(({ re }) => re.test(text));

function stated(segment: Segment): Found[] {
  const found: Found[] = [];
  for (const { index } of segment.text.matchAll(/\s?[:=]\s?/g)) {
    const label = labelOf(segment.text.slice(0, index));
    if (!label) continue;
    const from =
      index + /^\s?[:=]\s?/.exec(segment.text.slice(index))![0].length;
    const value = segment.text.slice(from).replace(/["';,]+$/, "");
    const sure = label.check(value.replace(/^["']/, ""), true);
    if (sure === null) continue;
    found.push({ type: label.type, sure, from, to: from + value.length });
  }
  return found;
}

function matches(segment: Segment): Found[] {
  const found = stated(segment);
  for (const { type, re, check } of PATTERNS) {
    for (const match of segment.text.matchAll(re)) {
      const sure = check ? check(match[0]) : true;
      if (sure === null) continue;
      found.push({
        type,
        sure,
        from: match.index,
        to: match.index + match[0].length,
      });
    }
  }
  return found;
}

// The first says what it is; a sure one beats a maybe.
function withoutOverlaps(found: Found[]): Found[] {
  const kept: Found[] = [];
  const bySure = found.toSorted((a, b) => Number(b.sure) - Number(a.sure));
  for (const item of bySure) {
    const other = kept.find((k) => k.from < item.to && item.from < k.to);
    if (!other) kept.push({ ...item });
    else if (item.sure) {
      other.from = Math.min(other.from, item.from);
      other.to = Math.max(other.to, item.to);
    }
  }
  return kept;
}

const isBelow = (label: Segment, value: Segment): boolean => {
  const gap = value.y - (label.y + label.height);
  return (
    gap > 0 &&
    gap < 3 * label.height &&
    Math.abs(value.x - label.x) < 2.5 * label.height
  );
};

export function findSensitive(lines: readonly Line[]): SensitiveHit[] {
  const hits: SensitiveHit[] = [];
  const segments = lines.flat();
  const add = (segment: Segment, { type, sure, from, to }: Found): void => {
    hits.push({
      type,
      sure,
      text: segment.text.slice(from, to),
      rect: rectOfChars(segment, from, to),
    });
  };
  const named = new Map<Segment, Found>();
  lines.forEach((line) =>
    line.forEach((segment, i) => {
      const label = labelOf(segment.text.replace(/\s?[:=*]$/, ""));
      // A label is short; a sentence can end in the same word.
      if (!label || segment.words.length > 4) return;
      const next = line[i + 1];
      const value = next ?? segments.find((s) => isBelow(segment, s));
      const sure = value ? label.check(value.text, false) : null;
      if (!value || sure === null) return;
      named.set(value, {
        type: label.type,
        sure,
        from: 0,
        to: value.text.length,
      });
    }),
  );
  for (const segment of segments) {
    const label = named.get(segment);
    const own = matches(segment);
    // What a value looks like says more than the label next to it.
    const sureOwn = own.some(({ sure }) => sure);
    const found = label && !sureOwn ? [label, ...own] : own;
    for (const item of withoutOverlaps(found)) add(segment, item);
  }
  return hits;
}
