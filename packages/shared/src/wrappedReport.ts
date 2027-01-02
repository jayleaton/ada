import type { WrappedFamily, WrappedModel } from "@t3tools/contracts/wrapped";
import type { WrappedMachines } from "./wrappedMachines.ts";

/** Every IANA time zone offset is a multiple of this, so a quarter hour is in one local hour. */
export const QUARTER_HOUR_MS = 900_000;

const DRIVER_FAMILY: Readonly<Record<string, WrappedFamily>> = {
  claudeAgent: "claude",
  codex: "codex",
  antigravity: "gemini",
  cursor: "cursor",
  grok: "cursor",
  opencode: "opencode",
  kiro: "kiro",
  muse: "muse",
  pi: "pi",
  fx: "fx",
};

/**
 * What to call the models of providers with no public list to check a name against. An account can
 * list early-access ones, and people share Wrapped, so these go by the provider's own name.
 */
export const WRAPPED_VENDOR_NAMES: Readonly<Record<string, string>> = {
  cursor: "Grok Build",
  grok: "Grok Build",
  kiro: "Kiro",
  muse: "Muse Code",
};

/** The retired Grok driver lists no models, so everything it ran goes by its vendor's name. */
export const retiredVendorName = (driver: string | null) =>
  driver === "grok" ? WRAPPED_VENDOR_NAMES[driver] : undefined;

export function wrappedFamilyOf(driver: string | null, model: string): WrappedFamily {
  if (/claude/i.test(model)) return "claude";
  if (/gemini/i.test(model)) return "gemini";
  if (/gpt|codex/i.test(model)) return "codex";
  if (/grok/i.test(model)) return "cursor";
  if (/muse/i.test(model)) return "muse";
  return (driver !== null && DRIVER_FAMILY[driver]) || "other";
}

/**
 * "Claude Opus 5.5" and "Gemini 3.8 Flash (High)" are "Opus 5.5" and "Gemini 3.8 Flash" here.
 * Codex's own list has "GPT-6.3-Astra" for what the manifest calls "GPT-6.3 Astra", and
 * Antigravity's has "Gemini Neon" for "Gemini 4 Neon".
 */
export const wrappedModelName = (name: string) =>
  name
    .replace(/^Claude /u, "")
    .replace(/ \((?:Minimal|Low|Medium|High|Max)\)$/u, "")
    .replace(/^Gemini Neon$/u, "Gemini 4 Neon")
    .replace(
      /^(GPT-[\d.]+)((?:-[A-Z][a-z]+)+)$/u,
      (_, version: string, rest: string) => version + rest.replaceAll("-", " "),
    );

/** How much time one bar covers. Most people are new, so short histories use weeks or days. */
export type WrappedUnit = "month" | "week" | "day";

export interface WrappedTrend {
  /** One bar per period, oldest first. Null when the period has too little to show. */
  readonly bars: ReadonlyArray<{ readonly start: string; readonly value: number | null }>;
  /** Index of the highest bar with enough active days to name. */
  readonly peak: number;
  /** Index of the newest bar with enough active days to name. */
  readonly latest: number;
  /** Index of the oldest such bar when `latest` is far from it; null when little changed. */
  readonly changedFrom: number | null;
}

/** One of the viewer's numbers against everyone else's, over the compared days. */
export interface WrappedComparison {
  readonly value: number;
  /** The median of everyone else. */
  readonly typical: number;
  readonly topPercent: number;
}

/** Stats that can earn a place among everyone else. */
export type WrappedRanking =
  | "agentsAtOnce"
  | "tasksHandedOff"
  | "agentMinutesPerPrompt"
  | "busiestDay"
  | "nightPrompts"
  | "earlyPrompts"
  | "weekendPrompts"
  | "phonePrompts";

/** A job title for the person's year, from their rarest place or else from what they do most. */
export type WrappedTitle =
  | "airTrafficController"
  | "middleManager"
  | "absenteeBoss"
  | "speedrunner"
  | "nightShift"
  | "openingShift"
  | "weekendWarrior"
  | "remoteWorker"
  | "freeAgent"
  | "regular";

/** A person's year over all their machines. A part is missing when there is too little for it. */
export interface WrappedReport {
  readonly year: number;
  /** The days the comparisons cover, both included. */
  readonly comparedFrom: string;
  readonly comparedTo: string;
  readonly unit: WrappedUnit;
  /** The first day with a prompt; null without any. */
  readonly since: string | null;
  readonly prompts: number;
  readonly settledThreads: number;
  /** Prompts on every active day, oldest first. */
  readonly daily: ReadonlyArray<{ readonly day: string; readonly prompts: number }>;
  readonly families?: ReadonlyArray<{
    readonly start: string;
    /** Shares from 0 to 1, of the families used; null when the period has too little to show. */
    readonly shares: Readonly<Partial<Record<WrappedFamily, number>>> | null;
  }>;
  /** The most prompted model of each day, and for how many days each one was that. */
  readonly mainModel?: {
    readonly days: ReadonlyArray<{ readonly day: string; readonly model: string }>;
    readonly ranking: ReadonlyArray<{ readonly model: WrappedModel; readonly days: number }>;
  };
  /** Tasks one model handed to another, most first. */
  readonly handoffs?: ReadonlyArray<{
    readonly from: WrappedModel;
    readonly to: WrappedModel;
    readonly tasks: number;
  }>;
  readonly promptsPerDay?: WrappedTrend;
  readonly hours?: {
    /** Prompts in each local hour, midnight first. */
    readonly prompts: ReadonlyArray<number>;
    readonly busiest: number;
    /** The longest stretch with almost no prompts. It can wrap past midnight. */
    readonly quiet?: { readonly from: number; readonly length: number };
  };
  /** The share of people who started later, from 0 to 100. */
  readonly startedBeforePercent?: number;
  /** Most agents working at the same moment in the compared days, ranked or not. */
  readonly peakAgents: number;
  /** That moment, and when each of those agents started and finished. */
  readonly peak?: { readonly at: number; readonly spans: ReadonlyArray<Span> };
  /** Only places in the top 10%, rarest first. */
  readonly rankings: ReadonlyArray<WrappedComparison & { readonly stat: WrappedRanking }>;
  /** The thread with the most prompts, and how many each of its days got. */
  readonly longestThread?: {
    readonly threadId: string;
    readonly prompts: number;
    readonly days: ReadonlyArray<{ readonly day: string; readonly prompts: number }>;
  };
  /** The break between two prompts in which agents worked the most, and their runs inside it. */
  readonly away?: Span & {
    readonly agentHours: number;
    readonly spans: ReadonlyArray<Span & { readonly threadId: string }>;
  };
  /** The day agents worked the most hours between them, only when that is more than a day has. */
  readonly workday?: {
    readonly day: string;
    readonly agentHours: number;
    /** Longest first. */
    readonly threads: ReadonlyArray<{ readonly threadId: string; readonly hours: number }>;
  };
  /** New models and the first prompt each one got, quickest first. */
  readonly launches?: ReadonlyArray<{
    readonly model: WrappedModel;
    readonly launchedAt: number;
    readonly triedAt: number;
  }>;
  /** API-price USD from Ada's own turns, only when at least $20 was priced. */
  readonly spend?: {
    /** Earliest priced day (`YYYY-MM-DD`). */
    readonly since: string;
    /** Latest priced day. Agents can go on after the last prompt. */
    readonly until: string;
    readonly totalUsd: number;
    /** Top priced models (up to 3), most first. */
    readonly models: ReadonlyArray<{ readonly model: WrappedModel; readonly usd: number }>;
    /** Everything beyond the top 3 models (including unlisted models). */
    readonly restUsd: number;
    /** What the compared days cost, and its place among everyone's Ada spend if in the top 10%. */
    readonly recentUsd: number;
    readonly topPercent?: number;
    /** Single highest-spend day across all machines. */
    readonly peakDay?: { readonly day: string; readonly usd: number };
    /** Set when one family led prompts in the priced window while another took the majority of spend. */
    readonly contrast?: {
      readonly promptFamily: WrappedFamily;
      readonly spendFamily: WrappedFamily;
      readonly spendShare: number;
    };
  };
  /** The same spend by machine, beside what the agents there cost in every tool. */
  readonly machines?: WrappedMachines;
  readonly title: WrappedTitle;
}

interface Span {
  readonly startedAt: number;
  readonly endedAt: number;
}
