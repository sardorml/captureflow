import { describe, expect, it } from "vitest";
import { findSensitive, passesIban, passesLuhn } from "./sensitive";
import { toLines, type Word } from "./text";

const CHAR = 10;

// Words of one line, laid out as wide as they are long.
function wordsOf(text: string, y = 100, left = 0): Word[] {
  let x = left;
  return text.split(" ").map((word) => {
    const at = x;
    x += (word.length + 1) * CHAR;
    return { text: word, x: at, y, width: word.length * CHAR, height: 18 };
  });
}

const typesIn = (text: string): string[] =>
  findSensitive(toLines(wordsOf(text))).map(({ type }) => type);

describe("findSensitive", () => {
  it.each([
    ["Write to jamie.rowan@example.com today", "email"],
    ["jamie.rowan©example.com", "email"],
    ["Call +1 (415) 555-0134", "phone"],
    ["4242 4242 4242 4242", "card"],
    ["DE89 3704 0044 0532 0130 00", "bank"],
    ["536-22-8841", "id"],
    [`OPENAI_API_KEY=sk-proj-${"Zk83LmQ0vTn5".repeat(2)}`, "key"],
    ["postgres://admin:hunter2pass@db.example.com:5432/app", "key"],
    ["SMTP_PASSWORD=c0rrect-h0rse!", "password"],
    ["1420 Maple Street, Springfield, IL 62704", "address"],
  ])("finds %s", (text, type) => {
    expect(typesIn(text)).toContain(type);
  });

  it.each([
    "Passwords must have at least 12 characters.",
    "Your API keys are listed on the developer page, and tokens expire after 90 days.",
    "Order #100482 shipped on 2026-11-02 at 14:35. The total was $1,284.50 including tax.",
    "Follow @examplehq for updates. Build 20261102.4 passed 1009 tests in 42.7 seconds.",
    "Invoice INV-2026-0042 covers the period 01/11/2026 - 30/11/2026.",
    "Resolution 1920x1080, 60 fps, 8000 kbps.",
    "Read the guide at docs.example.com/guides/getting-started for more.",
    "All rights reserved © Example. Ask us anything",
  ])("leaves alone: %s", (text) => {
    expect(typesIn(text)).toEqual([]);
  });

  it("gives the place of the match, not of its line", () => {
    const [hit] = findSensitive(
      toLines(wordsOf("Mail a.stone@example.org now")),
    );
    expect(hit!.rect.x).toBeCloseTo(5 * CHAR, 0);
    expect(hit!.rect.width).toBeCloseTo("a.stone@example.org".length * CHAR, 0);
  });
});

describe("check digits", () => {
  it("tells card numbers from others", () => {
    expect(passesLuhn("4242424242424242")).toBe(true);
    expect(passesLuhn("4242424242424241")).toBe(false);
  });
  it("tells bank accounts from others", () => {
    expect(passesIban("DE89 3704 0044 0532 0130 00")).toBe(true);
    expect(passesIban("DE89 3704 0044 0532 0130 01")).toBe(false);
  });
});
