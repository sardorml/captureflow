import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  formatBytes,
  formatDuration,
  formatRelativeLong,
  formatPostedAt,
  formatRelativeShort,
  formatTimestamp,
  initials,
  formatTimestampTenths,
  parseTimestampInput,
} from "./format";

describe("formatBytes", () => {
  it("handles zero / negative / non-finite", () => {
    expect(formatBytes(0)).toBe("0 B");
    expect(formatBytes(-5)).toBe("0 B");
    expect(formatBytes(NaN)).toBe("0 B");
  });
  it("formats across units with adaptive precision", () => {
    expect(formatBytes(500)).toBe("500 B");
    expect(formatBytes(1024)).toBe("1.0 KB");
    expect(formatBytes(1536)).toBe("1.5 KB");
    expect(formatBytes(10 * 1024)).toBe("10 KB");
    expect(formatBytes(1024 * 1024)).toBe("1.0 MB");
    expect(formatBytes(5 * 1024 * 1024 * 1024)).toBe("5.0 GB");
  });
});

describe("formatDuration", () => {
  it("formats m:ss", () => {
    expect(formatDuration(0)).toBe("0:00");
    expect(formatDuration(65000)).toBe("1:05");
    expect(formatDuration(600000)).toBe("10:00");
  });
});

describe("formatTimestamp", () => {
  it("formats m:ss under an hour", () => {
    expect(formatTimestamp(0)).toBe("0:00");
    expect(formatTimestamp(65000)).toBe("1:05");
  });
  it("formats h:mm:ss past an hour (the regression fix)", () => {
    expect(formatTimestamp(3661000)).toBe("1:01:01");
    expect(formatTimestamp(4530000)).toBe("1:15:30");
  });
  it("clamps negatives to zero", () => {
    expect(formatTimestamp(-1000)).toBe("0:00");
  });
});

describe("relative time", () => {
  const NOW = 1_700_000_000_000;
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
  });
  afterEach(() => vi.useRealTimers());

  const ago = (ms: number) => NOW - ms;
  const S = 1000;
  const MIN = 60 * S;
  const HR = 60 * MIN;
  const DAY = 24 * HR;

  it("formatRelativeShort", () => {
    expect(formatRelativeShort(NOW + 5 * S)).toBe("just now");
    expect(formatRelativeShort(ago(10 * S))).toBe("just now");
    expect(formatRelativeShort(ago(90 * S))).toBe("1m ago");
    expect(formatRelativeShort(ago(2 * HR))).toBe("2h ago");
    expect(formatRelativeShort(ago(3 * DAY))).toBe("3d ago");
    expect(formatRelativeShort(ago(40 * DAY))).toBe("1mo ago");
    expect(formatRelativeShort(ago(400 * DAY))).toBe("1y ago");
  });

  it("formatRelativeLong", () => {
    expect(formatRelativeLong(ago(90 * S))).toBe("1 minute ago");
    expect(formatRelativeLong(ago(5 * MIN))).toBe("5 minutes ago");
    expect(formatRelativeLong(ago(1 * HR))).toBe("about 1 hour ago");
    expect(formatRelativeLong(ago(2 * HR))).toBe("about 2 hours ago");
    expect(formatRelativeLong(ago(1 * DAY))).toBe("1 day ago");
    expect(formatRelativeLong(ago(10 * DAY))).toBe("1 week ago");
    expect(formatRelativeLong(ago(40 * DAY))).toBe("1 month ago");
  });
});

describe("initials", () => {
  it("takes up to two uppercase initials", () => {
    expect(initials("Sardor Mamadaliyev")).toBe("SM");
    expect(initials("alice")).toBe("A");
    expect(initials("a b c d")).toBe("AB");
  });
  it("returns ? for empty/whitespace", () => {
    expect(initials("")).toBe("?");
    expect(initials("   ")).toBe("?");
  });
});

describe("formatPostedAt", () => {
  const utc = { locale: "en-US", timeZone: "UTC" };
  const now = Date.UTC(2026, 9, 27, 18, 0);

  it("names today and yesterday with the time", () => {
    expect(formatPostedAt(Date.UTC(2026, 9, 27, 14, 14), now, utc)).toBe(
      "Today at 2:14 PM",
    );
    expect(formatPostedAt(Date.UTC(2026, 9, 26, 9, 3), now, utc)).toBe(
      "Yesterday at 9:03 AM",
    );
  });

  it("gives the date and time earlier this year, and the year before that", () => {
    expect(formatPostedAt(Date.UTC(2026, 9, 20, 16, 40), now, utc)).toBe(
      "Oct 20 at 4:40 PM",
    );
    expect(formatPostedAt(Date.UTC(2025, 9, 26, 16, 40), now, utc)).toBe(
      "Oct 26, 2025",
    );
  });

  it("decides the day in the viewer's zone", () => {
    const lateUtc = Date.UTC(2026, 9, 27, 1, 0);
    expect(
      formatPostedAt(lateUtc, now, {
        locale: "en-US",
        timeZone: "America/New_York",
      }),
    ).toBe("Yesterday at 9:00 PM");
  });
});

describe("editable timestamps", () => {
  it("shows tenths of a second", () => {
    expect(formatTimestampTenths(2552)).toBe("0:02.6");
    expect(formatTimestampTenths(59_960)).toBe("1:00.0");
    expect(formatTimestampTenths(3_661_200)).toBe("1:01:01.2");
  });

  it("reads what people type", () => {
    expect(parseTimestampInput("2.5")).toBe(2500);
    expect(parseTimestampInput(" 0:02,5 ")).toBe(2500);
    expect(parseTimestampInput("1:02:03")).toBe(3_723_000);
    for (const junk of ["", "abc", "-1", "1:", "1:2:3:4", "1.2:3"]) {
      expect(parseTimestampInput(junk)).toBeNull();
    }
  });
});
