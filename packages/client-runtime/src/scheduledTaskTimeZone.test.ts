import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { nextLocalHour, scheduleTimeZoneLabel } from "./scheduledTaskTimeZone.ts";

const originalTimeZone = process.env.TZ;

afterEach(() => {
  process.env.TZ = originalTimeZone;
});

describe("nextLocalHour", () => {
  it("rounds to the next local hour in a half-hour offset zone", () => {
    process.env.TZ = "Asia/Kolkata";
    // 10:10 IST; rounding to the UTC hour would suggest 10:30.
    expect(nextLocalHour(Date.parse("2026-03-10T04:40:00Z")).toISOString()).toBe(
      "2026-03-10T05:30:00.000Z",
    );
  });

  it("skips a half-hour daylight saving gap", () => {
    process.env.TZ = "Australia/Lord_Howe";
    // 01:10 local before 02:00 jumps to 02:30; suggest 03:00, not 02:30.
    expect(nextLocalHour(Date.parse("2026-10-03T14:40:00Z")).toISOString()).toBe(
      "2026-10-03T16:00:00.000Z",
    );
  });
});

describe("scheduleTimeZoneLabel", () => {
  it("uses short names instead of full IANA zones", () => {
    expect(scheduleTimeZoneLabel(undefined)).toBeUndefined();
    expect(scheduleTimeZoneLabel("Unsupported/Zone")).toBeUndefined();
    expect(scheduleTimeZoneLabel("Etc/UTC")).toBe("UTC");
    expect(scheduleTimeZoneLabel("America/Los_Angeles")).toMatch(/^P[DS]T$/);
    expect(scheduleTimeZoneLabel("Asia/Bangkok")).toBe("GMT+7");
  });

  it("labels each run with its own seasonal offset", () => {
    const zone = "America/Los_Angeles";
    expect(scheduleTimeZoneLabel(zone, "2026-01-15T17:00:00Z")).toBe("PST");
    expect(scheduleTimeZoneLabel(zone, "2026-07-15T17:00:00Z")).toBe("PDT");
    expect(scheduleTimeZoneLabel(zone, "2026-01-16T17:00:00Z")).toBe("PST");
  });
});

it("keeps the offset when the zone name part drops it", () => {
  const formatToParts = Intl.DateTimeFormat.prototype.formatToParts;
  // Mimics an Intl that returns "GMT+7" as a "GMT" name followed by a "+7" literal.
  using _parts = vi
    .spyOn(Intl.DateTimeFormat.prototype, "formatToParts")
    .mockImplementation(function (this: Intl.DateTimeFormat, date) {
      return formatToParts.call(this, date).flatMap((part) =>
        part.type === "timeZoneName" && /^GMT[+-]/.test(part.value)
          ? [
              { type: "timeZoneName" as const, value: "GMT" },
              { type: "literal" as const, value: part.value.slice(3) },
            ]
          : [part],
      );
    });
  expect(scheduleTimeZoneLabel("Asia/Bangkok", "2026-11-16T02:00:00Z")).toBe("GMT+7");
  expect(scheduleTimeZoneLabel("Asia/Kolkata", "2026-11-16T03:30:00Z")).toBe("GMT+5:30");
  expect(scheduleTimeZoneLabel("Europe/London", "2027-01-15T09:00:00Z")).toBe("GMT");
});
