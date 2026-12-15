import {
  isDroppableRoutineOtlpRecord,
  type TraceRecord,
  type TraceSampling,
  type TraceSink,
} from "@t3tools/shared/observability";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

export class BrowserTraceCollector extends Context.Service<
  BrowserTraceCollector,
  {
    readonly record: (records: ReadonlyArray<TraceRecord>) => Effect.Effect<void>;
  }
>()("t3/observability/BrowserTraceCollector") {}

/**
 * Browser spans arrive finished and in batches, so the local file samples them
 * by trace: every routine span of a trace is kept or dropped together. Roots,
 * failures, slow spans, and lifecycle names are always kept.
 */
export const keepBrowserRecord = (record: TraceRecord, sampling: TraceSampling): boolean =>
  sampling.rate >= 1 ||
  record.parentSpanId === undefined ||
  record.durationMs >= sampling.slowSpanMs ||
  // OTLP status code 2 is ERROR.
  (record.type === "otlp-span" ? record.status?.code === "2" : record.exit._tag !== "Success") ||
  sampling.keepName?.(record.name) === true ||
  Number.parseInt(record.traceId.slice(-8), 16) / 2 ** 32 < sampling.rate;

/** @public */
export const make = (
  sink: TraceSink,
  options: { readonly sampling?: TraceSampling; readonly sampleRoutineSpans: boolean },
): BrowserTraceCollector["Service"] =>
  BrowserTraceCollector.of({
    record: Effect.fn("BrowserTraceCollector.record")(function (records) {
      return Effect.sync(() => {
        for (const record of records) {
          if (
            options.sampleRoutineSpans &&
            record.type === "otlp-span" &&
            isDroppableRoutineOtlpRecord(record)
          ) {
            continue;
          }
          if (options.sampling === undefined || keepBrowserRecord(record, options.sampling)) {
            sink.push(record);
          }
        }
      });
    }),
  });

export const layer = (
  sink: TraceSink,
  options: { readonly sampling?: TraceSampling; readonly sampleRoutineSpans: boolean },
) => Layer.succeed(BrowserTraceCollector, make(sink, options));
