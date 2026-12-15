import { assert, describe, expect, it } from "@effect/vitest";
import type { OtlpTraceRecord, TraceRecord, TraceSink } from "@t3tools/shared/observability";
import { routineSpan } from "@t3tools/shared/routineSpan";
import * as Effect from "effect/Effect";

import * as BrowserTraceCollector from "./BrowserTraceCollector.ts";

const span = (overrides: Partial<OtlpTraceRecord>): OtlpTraceRecord => ({
  type: "otlp-span",
  name: "EnvironmentRegistry.getEntry",
  kind: "internal",
  traceId: "0af7651916cd43dd8448eb211c80319c",
  spanId: "b7ad6b7169203331",
  sampled: true,
  startTimeUnixNano: "1000000",
  endTimeUnixNano: "1100000",
  durationMs: 0.1,
  attributes: routineSpan,
  events: [],
  links: [],
  resourceAttributes: {},
  scope: { attributes: {} },
  status: { code: "0" },
  ...overrides,
});

const collect = (records: ReadonlyArray<TraceRecord>, sampleRoutineSpans: boolean) =>
  Effect.gen(function* () {
    const written: Array<string> = [];
    const sink: TraceSink = {
      filePath: "unused",
      push: (record) => written.push(record.spanId),
      flush: Effect.void,
      flushSync: () => {},
      close: () => Effect.void,
    };
    yield* BrowserTraceCollector.make(sink, { sampleRoutineSpans }).record(records);
    return written;
  });

it.effect("samples fast successful routine client spans like local routine spans", () =>
  Effect.gen(function* () {
    const records = [
      span({ spanId: "routine-fast" }),
      span({ spanId: "routine-sampled00" }),
      span({ spanId: "not-routine", attributes: {} }),
      span({ spanId: "slow", durationMs: 25 }),
      span({ spanId: "failed", status: { code: "2", message: "boom" } }),
      span({
        spanId: "interrupted",
        attributes: { ...routineSpan, "effect.fiber.interrupted": true },
      }),
      span({
        spanId: "with-event",
        events: [{ name: "log", timeUnixNano: "1050000", attributes: {} }],
      }),
    ];

    expect(yield* collect(records, true)).toEqual([
      "routine-sampled00",
      "not-routine",
      "slow",
      "failed",
      "interrupted",
      "with-event",
    ]);
    expect(yield* collect(records, false)).toHaveLength(records.length);
  }),
);

const record = (overrides: Partial<OtlpTraceRecord>, root = false): OtlpTraceRecord => ({
  type: "otlp-span",
  name: "EnvironmentThreadState.applyItems",
  kind: "internal",
  traceId: "0123456789abcdef0123456789abcdef",
  spanId: "0123456789abcdef",
  ...(root ? {} : { parentSpanId: "fedcba9876543210" }),
  sampled: true,
  startTimeUnixNano: "0",
  endTimeUnixNano: "1000000",
  durationMs: 1,
  attributes: {},
  events: [],
  links: [],
  resourceAttributes: {},
  scope: { attributes: {} },
  status: { code: "1" },
  ...overrides,
});

describe("keepBrowserRecord", () => {
  const sampling = { rate: 0.05, slowSpanMs: 1_000 };
  const sampledInTrace = "ffffffffffffffffffffffff00000000";
  const sampledOutTrace = "00000000000000000000000ffffffff";

  it("samples routine spans by trace and always keeps roots, failures, and slow spans", () => {
    assert.isTrue(
      BrowserTraceCollector.keepBrowserRecord(record({ traceId: sampledInTrace }), sampling),
    );
    assert.isFalse(
      BrowserTraceCollector.keepBrowserRecord(record({ traceId: sampledOutTrace }), sampling),
    );
    assert.isTrue(
      BrowserTraceCollector.keepBrowserRecord(record({ traceId: sampledOutTrace }, true), sampling),
    );
    assert.isTrue(
      BrowserTraceCollector.keepBrowserRecord(
        record({ traceId: sampledOutTrace, status: { code: "2" } }),
        sampling,
      ),
    );
    assert.isTrue(
      BrowserTraceCollector.keepBrowserRecord(
        record({ traceId: sampledOutTrace, durationMs: 1_000 }),
        sampling,
      ),
    );
    assert.isTrue(
      BrowserTraceCollector.keepBrowserRecord(record({ traceId: sampledOutTrace }), {
        ...sampling,
        rate: 1,
      }),
    );
  });
});
