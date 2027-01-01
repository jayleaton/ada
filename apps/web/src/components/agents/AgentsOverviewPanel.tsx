import { formatCompactRelativeTime } from "@t3tools/client-runtime/relative-time";
import {
  selectAgentsOverview,
  type AgentsOverviewItem,
  type AgentsOverviewTone,
} from "@t3tools/client-runtime/state/agents-overview";
import { Link, useNavigate } from "@tanstack/react-router";
import * as Schema from "effect/Schema";
import { T, useGT, useMessages } from "gt-react";
import {
  ActivityIcon,
  CheckIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  ClockIcon,
  MoreHorizontalIcon,
  XIcon,
} from "lucide-react";
import { useState, type MouseEvent as ReactMouseEvent } from "react";

import { ensureExpandedParent } from "../../hooks/useExpandedParents";
import { useLocalStorage } from "../../hooks/useLocalStorage";
import { useNowMinute } from "../../hooks/useNowMinute";
import { useOpenPrLink } from "../../lib/openPullRequestLink";
import { cn } from "../../lib/utils";
import { useAgentProfiles } from "../../state/agentProfiles";
import { useQuietThreadShells } from "../../state/entities";
import { useScheduledWakeThreadKeys } from "../../state/scheduledTasks";
import { textDirection } from "../../textDirection";
import { Button } from "../ui/button";
import { ScrollArea } from "../ui/scroll-area";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";

const DISMISSED_OVERVIEW_STORAGE_KEY = "t3code:agents:overview-dismissed";
const DISMISSED_OVERVIEW_SCHEMA = Schema.Record(Schema.String, Schema.String);
const EMPTY_DISMISSED: Record<string, string> = {};

type OverviewTab = "all" | "attention";

/** Isolated minute subscription so relative-time ticks never re-render the timeline. */
function OverviewRelativeTime({ timestamp }: { readonly timestamp: string }) {
  const m = useMessages();
  useNowMinute();
  const label = formatCompactRelativeTime(timestamp, m) || undefined;
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <time
            className="shrink-0 text-xs tabular-nums text-muted-foreground"
            dateTime={timestamp}
          />
        }
      >
        {label === "just now" ? "now" : label}
      </TooltipTrigger>
      <TooltipPopup>{new Date(timestamp).toLocaleString()}</TooltipPopup>
    </Tooltip>
  );
}

function OverviewToneBadge({ tone }: { readonly tone: AgentsOverviewTone }) {
  const badgeClass =
    tone === "warning"
      ? "border-warning/80 text-warning-foreground"
      : tone === "error"
        ? "border-destructive/80 text-destructive"
        : tone === "success"
          ? "border-success/80 text-success-foreground"
          : tone === "info"
            ? "border-info/80 text-info-foreground"
            : "border-muted-foreground/50 text-muted-foreground";
  return (
    <span
      aria-hidden="true"
      className={cn(
        "flex size-6 shrink-0 items-center justify-center rounded-full border bg-background/60",
        badgeClass,
      )}
    >
      {tone === "warning" ? (
        <span className="text-xs font-bold leading-none">!</span>
      ) : tone === "error" ? (
        <XIcon className="size-3.5" />
      ) : tone === "success" ? (
        <CheckIcon className="size-3.5" />
      ) : tone === "info" ? (
        <MoreHorizontalIcon className="size-3.5" />
      ) : (
        <ClockIcon className="size-3" />
      )}
    </span>
  );
}

/**
 * Cross-Captain live overview stacked below Thread Details in the Agents
 * workspace. Driven strictly from quiet visible shells, profiles, and scheduled
 * wakes so opening it never adds per-thread detail subscriptions or polling.
 */
export function AgentsOverviewPanel() {
  const gt = useGT();
  const m = useMessages();
  const navigate = useNavigate();
  const openPrLink = useOpenPrLink();
  const threads = useQuietThreadShells();
  const profiles = useAgentProfiles();
  const scheduledWakeKeys = useScheduledWakeThreadKeys();
  const [tab, setTab] = useState<OverviewTab>("all");
  const [showHistory, setShowHistory] = useState(false);
  const [dismissed, setDismissed] = useLocalStorage(
    DISMISSED_OVERVIEW_STORAGE_KEY,
    EMPTY_DISMISSED,
    DISMISSED_OVERVIEW_SCHEMA,
  );

  const overview = selectAgentsOverview({
    threads,
    profiles,
    scheduledWakeKeys,
    dismissedSignatures: dismissed,
  });

  const visibleItems = showHistory
    ? overview.historyItems
    : tab === "attention"
      ? overview.attentionItems
      : overview.items;

  const dismissItem = (item: AgentsOverviewItem) => {
    setDismissed((current) => ({ ...current, [item.key]: item.signature }));
  };

  const restoreItem = (key: string) => {
    setDismissed((current) =>
      Object.fromEntries(Object.entries(current).filter(([candidate]) => candidate !== key)),
    );
  };

  const runPrimaryAction = (
    event: ReactMouseEvent<HTMLButtonElement>,
    item: AgentsOverviewItem,
  ) => {
    if (item.pullRequestUrl !== null) {
      openPrLink(event, item.pullRequestUrl, undefined, item.thread.environmentId);
      return;
    }
    if (item.actionKind === "view-runners") {
      ensureExpandedParent(item.key);
      const card = document.querySelector<HTMLElement>(
        `[data-agent-card-key="${CSS.escape(item.key)}"]`,
      );
      if (card && card.offsetParent !== null) {
        card.scrollIntoView({ block: "nearest", behavior: "smooth" });
        return;
      }
    }
    void navigate({
      to: "/agents/$environmentId/$threadId",
      params: {
        environmentId: item.targetThread.environmentId,
        threadId: item.targetThread.id,
      },
    });
  };

  return (
    <section
      aria-label={gt`Overview`}
      data-agents-overview-panel
      className="dropdown-glass isolate contain-paint flex min-h-0 flex-1 flex-col overflow-hidden rounded-2xl"
    >
      <header className="flex shrink-0 items-center justify-between gap-2 px-3.5 pt-3 pb-2">
        <div className="flex min-w-0 items-center gap-2">
          <ActivityIcon aria-hidden="true" className="size-4 shrink-0 text-primary" />
          <h2 className="truncate text-sm font-semibold text-foreground">
            <T>Overview</T>
          </h2>
        </div>
        <span className="inline-flex shrink-0 items-center gap-1.5 text-xs text-muted-foreground">
          <span aria-hidden="true" className="size-2 rounded-full bg-success" />
          <T>Live</T>
        </span>
      </header>

      <div
        role="tablist"
        aria-label={gt`Overview filter`}
        className="flex shrink-0 items-center gap-4 border-b border-border/65 px-3.5"
      >
        <button
          type="button"
          role="tab"
          aria-selected={!showHistory && tab === "all"}
          onClick={() => {
            setShowHistory(false);
            setTab("all");
          }}
          className={cn(
            "-mb-px cursor-pointer border-b-2 pb-2 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
            !showHistory && tab === "all"
              ? "border-primary text-foreground"
              : "border-transparent text-muted-foreground hover:text-foreground",
          )}
        >
          <T>All captains</T>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={!showHistory && tab === "attention"}
          onClick={() => {
            setShowHistory(false);
            setTab("attention");
          }}
          className={cn(
            "-mb-px cursor-pointer border-b-2 pb-2 text-xs font-medium tabular-nums transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
            !showHistory && tab === "attention"
              ? "border-primary text-foreground"
              : "border-transparent text-muted-foreground hover:text-foreground",
          )}
        >
          {overview.attentionItems.length > 0
            ? gt`Needs attention (${{ count: overview.attentionItems.length }})`
            : gt`Needs attention`}
        </button>
      </div>

      <ScrollArea scrollFade className="min-h-0 flex-1">
        {visibleItems.length === 0 ? (
          <p className="px-4 py-6 text-center text-xs text-muted-foreground">
            {showHistory ? (
              <T>No dismissed or settled activity yet.</T>
            ) : tab === "attention" ? (
              <T>All clear. No captains need attention.</T>
            ) : (
              <T>No active captains right now.</T>
            )}
          </p>
        ) : (
          <ol className="m-0 list-none px-3.5 py-3">
            {visibleItems.map((item, index) => {
              const isLast = index === visibleItems.length - 1;
              return (
                <li
                  key={item.key}
                  data-overview-item-key={item.key}
                  data-overview-tone={item.tone}
                  className="flex gap-3"
                >
                  <div className="flex w-6 shrink-0 flex-col items-center">
                    <OverviewToneBadge tone={item.tone} />
                    {!isLast && (
                      <span aria-hidden="true" className="my-1.5 w-px flex-1 bg-border/70" />
                    )}
                  </div>
                  <div className={cn("min-w-0 flex-1", !isLast && "pb-4")}>
                    <div className="flex items-baseline justify-between gap-2">
                      <Link
                        to="/agents/$environmentId/$threadId"
                        params={{
                          environmentId: item.thread.environmentId,
                          threadId: item.thread.id,
                        }}
                        className="min-w-0 truncate text-sm font-semibold text-foreground hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                        dir={textDirection(item.title)}
                      >
                        {item.title}
                      </Link>
                      <OverviewRelativeTime timestamp={item.activityAt} />
                    </div>
                    <p className="mt-0.5 text-xs leading-relaxed text-muted-foreground">
                      {m(item.summary)}
                    </p>
                    <div className="mt-2 flex flex-wrap items-center gap-2">
                      <Button
                        size="compact"
                        variant={item.tone === "warning" ? "default" : "outline"}
                        onClick={(event) => runPrimaryAction(event, item)}
                      >
                        {m(item.actionLabel)}
                      </Button>
                      {showHistory ? (
                        item.dismissed ? (
                          <Button
                            size="compact"
                            variant="ghost-muted"
                            onClick={() => restoreItem(item.key)}
                          >
                            <T>Restore</T>
                          </Button>
                        ) : null
                      ) : (
                        <Button
                          size="compact"
                          variant="ghost-muted"
                          onClick={() => dismissItem(item)}
                        >
                          <T>Dismiss</T>
                        </Button>
                      )}
                    </div>
                  </div>
                </li>
              );
            })}
          </ol>
        )}
      </ScrollArea>

      <footer className="shrink-0 border-t border-border/65 px-2 py-1.5">
        <button
          type="button"
          onClick={() => setShowHistory((current) => !current)}
          className="flex w-full cursor-pointer items-center justify-between rounded-lg px-2 py-1.5 text-xs font-medium text-muted-foreground transition-colors hover:bg-accent/60 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        >
          <span className="inline-flex items-center gap-1.5">
            {showHistory ? (
              <>
                <ChevronLeftIcon aria-hidden="true" className="size-3.5" />
                <T>Back to live</T>
              </>
            ) : (
              <T>View history</T>
            )}
          </span>
          {!showHistory && (
            <span className="inline-flex items-center gap-1 tabular-nums">
              {overview.historyItems.length > 0 ? overview.historyItems.length : null}
              <ChevronRightIcon aria-hidden="true" className="size-3.5" />
            </span>
          )}
        </button>
      </footer>
    </section>
  );
}
