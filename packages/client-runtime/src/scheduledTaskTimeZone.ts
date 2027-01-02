import * as DateTime from "effect/DateTime";

export function toDateTimeLocalValue(date: Date): string {
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

// The device's time zone can change between showing the local input and saving it.
export function scheduledRunAtDraft(iso?: string) {
  if (!iso) return { runAt: "", savedRunAt: null };
  const runAt = toDateTimeLocalValue(DateTime.toDateUtc(DateTime.makeUnsafe(iso)));
  return { runAt, savedRunAt: { iso, local: runAt } };
}

export function nextLocalHour(now: number): Date {
  const next = DateTime.toDate(DateTime.makeUnsafe(now));
  const offset = next.getTimezoneOffset();
  next.setHours(next.getHours() + 1, 0, 0, 0);
  // A repeated local hour can resolve to its earlier, already past occurrence.
  if (next.getTime() <= now) {
    next.setUTCMinutes(next.getUTCMinutes() + offset - next.getTimezoneOffset());
  }
  // A partial-hour DST gap can normalize a nonexistent 02:00 to 02:30.
  if (next.getMinutes() !== 0) next.setMinutes(60, 0, 0);
  return next;
}

const MINUTE_MS = 60_000;

/** Offset from UTC in minutes, read from numeric date parts rather than the zone name. */
function zoneOffsetMinutes(timeZone: string, at: number): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hour: "numeric",
    minute: "numeric",
  }).formatToParts(at);
  const part = (type: Intl.DateTimeFormatPartTypes) =>
    Number(parts.find((entry) => entry.type === type)?.value);
  const wallClock = Date.UTC(
    part("year"),
    part("month") - 1,
    part("day"),
    part("hour"),
    part("minute"),
  );
  return Math.round((wallClock - Math.floor(at / MINUTE_MS) * MINUTE_MS) / MINUTE_MS);
}

function offsetLabel(minutes: number): string {
  if (minutes === 0) return "GMT";
  const absolute = Math.abs(minutes);
  const hours = Math.floor(absolute / 60);
  const rest = absolute % 60;
  return `GMT${minutes < 0 ? "-" : "+"}${hours}${rest === 0 ? "" : `:${String(rest).padStart(2, "0")}`}`;
}

const zoneNameFormats = new Map<string, Intl.DateTimeFormat>();

/**
 * Short label for the server zone a fixed-time schedule runs in (PST/PDT, GMT+7), at the run
 * time when there is one and now otherwise, so the editor and the list name it the same way.
 */
export function scheduleTimeZoneLabel(
  timeZone: string | undefined,
  runAt?: string | null,
): string | undefined {
  if (timeZone === undefined) return undefined;
  if (timeZone === "Etc/UTC" || timeZone === "UTC" || timeZone === "GMT") return "UTC";
  try {
    const at = runAt
      ? DateTime.toEpochMillis(DateTime.makeUnsafe(runAt))
      : DateTime.toEpochMillis(DateTime.nowUnsafe());
    let format = zoneNameFormats.get(timeZone);
    if (format === undefined) {
      format = new Intl.DateTimeFormat("en-US", { timeZone, timeZoneName: "short" });
      zoneNameFormats.set(timeZone, format);
    }
    const name = format.formatToParts(at).find((part) => part.type === "timeZoneName")?.value;
    // Hermes on iOS can return "GMT+7" as a bare "GMT" name, which would claim the wrong zone.
    return name === "GMT" ? offsetLabel(zoneOffsetMinutes(timeZone, at)) : name;
  } catch {
    return undefined;
  }
}
