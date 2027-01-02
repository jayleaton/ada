import { scheduledTaskArchiveLabel } from "@t3tools/client-runtime/scheduled-task-archive";
import {
  scheduledTaskDeletesAt,
  scheduledTaskEffectiveIntervalMs,
  type ScheduledTask,
} from "@t3tools/contracts/scheduledTask";
import { mSource, msg, plural, part } from "gt-react-native";

import type { MessageResolver } from "../../i18n/messages";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

const INTERVAL_UNITS = [
  [
    7 * DAY,
    msg("Every week"),
    ({ count }: { count: number }) =>
      msg`${plural(
        { count },
        {
          one: part`${{ count }} week`,
          other: part`${{ count }} weeks`,
        },
      )}`,
  ],
  [
    DAY,
    msg("Every day"),
    ({ count }: { count: number }) =>
      msg`${plural(
        { count },
        {
          one: part`${{ count }} day`,
          other: part`${{ count }} days`,
        },
      )}`,
  ],
  [
    HOUR,
    msg("Every hour"),
    ({ count }: { count: number }) =>
      msg`${plural(
        { count },
        {
          one: part`${{ count }} hour`,
          other: part`${{ count }} hours`,
        },
      )}`,
  ],
  [
    MINUTE,
    msg("Every minute"),
    ({ count }: { count: number }) =>
      msg`${plural(
        { count },
        {
          one: part`${{ count }} minute`,
          other: part`${{ count }} minutes`,
        },
      )}`,
  ],
  [
    1_000,
    msg("Every second"),
    ({ count }: { count: number }) =>
      msg`${plural(
        { count },
        {
          one: part`${{ count }} second`,
          other: part`${{ count }} seconds`,
        },
      )}`,
  ],
  [
    1,
    msg("Every millisecond"),
    ({ count }: { count: number }) =>
      msg`${plural(
        { count },
        {
          one: part`${{ count }} millisecond`,
          other: part`${{ count }} milliseconds`,
        },
      )}`,
  ],
] as const;

export function formatScheduledTaskInterval(
  storedMs: number,
  resolve: MessageResolver = mSource,
): string {
  const everyMs = scheduledTaskEffectiveIntervalMs(storedMs);
  let remaining = everyMs;
  const parts: string[] = [];
  for (const [size, every, amount] of INTERVAL_UNITS) {
    const count = Math.floor(remaining / size);
    if (count === 0) continue;
    if (count === 1 && remaining === everyMs && remaining === size) return resolve(every);
    parts.push(resolve(amount({ count })));
    remaining %= size;
  }
  return resolve(msg`Every ${{ duration: parts.join(" ") }}`);
}

function localCalendarDay(date: Date): number {
  // Compare calendar days, not 24-hour spans: DST days can have 23 or 25 hours.
  return Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / DAY;
}

export function formatNextScheduledTaskRun(
  nextRunAt: string,
  now: number,
  resolve: MessageResolver = mSource,
): string {
  const next = new Date(nextRunAt);
  const current = new Date(now);
  const remaining = next.getTime() - now;
  if (!Number.isFinite(remaining)) return resolve(msg("Next run unavailable"));
  if (remaining <= 0) return resolve(msg("Next run due"));

  const days = localCalendarDay(next) - localCalendarDay(current);
  if (days === 0) {
    if (remaining < MINUTE) return resolve(msg("Next run in less than a minute"));
    const minutes = Math.round(remaining / MINUTE);
    if (minutes < 60) {
      return resolve(
        msg`${plural(
          { count: minutes },
          {
            one: part`Next run in ${{ count: minutes }} minute`,
            other: part`Next run in ${{ count: minutes }} minutes`,
          },
        )}`,
      );
    }
    return resolve(
      msg`${plural(
        { count: Math.round(remaining / HOUR) },
        {
          one: part`Next run in ${{ count: Math.round(remaining / HOUR) }} hour`,
          other: part`Next run in ${{ count: Math.round(remaining / HOUR) }} hours`,
        },
      )}`,
    );
  }

  const time = next.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  if (days === 1) return resolve(msg`Next run tomorrow at ${{ time }}`);
  // A week out repeats today's weekday, so it falls through to the date instead.
  if (days < 7) {
    const day = next.toLocaleDateString([], { weekday: "long" });
    return resolve(msg`Next run ${{ day }} at ${{ time }}`);
  }
  const date = next.toLocaleDateString([], {
    month: "short",
    day: "numeric",
    ...(next.getFullYear() !== current.getFullYear() ? { year: "numeric" as const } : {}),
  });
  return resolve(msg`Next run ${{ date }} at ${{ time }}`);
}

export function formatScheduledTaskArchive(
  task: Pick<ScheduledTask, "archivedAt" | "archiveReason">,
): string {
  const label = scheduledTaskArchiveLabel(task);
  const deletesAt = scheduledTaskDeletesAt(task);
  if (deletesAt === null) return label;
  const date = new Date(deletesAt).toLocaleDateString([], { dateStyle: "medium" });
  return `${label} · Deletes on ${date}`;
}
