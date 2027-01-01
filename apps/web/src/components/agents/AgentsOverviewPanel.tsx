import { formatCompactRelativeTime } from "@t3tools/client-runtime/relative-time";
import {
  createAgentsOverviewSelector,
  type AgentsOverviewItem,
  type AgentsOverviewTone,
} from "@t3tools/client-runtime/state/agents-overview";
import { useNavigate } from "@tanstack/react-router";
import * as Schema from "effect/Schema";
import { part, plural, T, useGT, useMessages } from "gt-react";
import {
  ActivityIcon,
  CheckIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  ClockIcon,
  MoreHorizontalIcon,
  RotateCcwIcon,
  XIcon,
} from "lucide-react";
import { memo, useState, type CSSProperties } from "react";

import { ensureExpandedParent } from "../../hooks/useExpandedParents";
import { useLocalStorage } from "../../hooks/useLocalStorage";
import { useNowMinute } from "../../hooks/useNowMinute";
import { cn } from "../../lib/utils";
import { useAgentProfiles } from "../../state/agentProfiles";
import { useQuietThreadShells } from "../../state/entities";
import { useScheduledWakeThreadKeys } from "../../state/scheduledTasks";
import { textDirection } from "../../textDirection";
import {
  THREAD_DETAILS_CARD_DEFAULT_WIDTH,
  THREAD_DETAILS_CARD_WIDTH_STORAGE_KEY,
} from "../chat/threadDetailsCardLayout";
import { Button } from "../ui/button";
import { ScrollArea } from "../ui/scroll-area";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";

const OVERVIEW_OPEN_STORAGE_KEY = "t3code:agents:overview-open";
const DISMISSED_OVERVIEW_STORAGE_KEY = "t3code:agents:overview-dismissed";
const DISMISSED_OVERVIEW_SCHEMA = Schema.Record(Schema.String, Schema.String);
const STORED_WIDTH_SCHEMA = Schema.NullOr(Schema.Finite);
const EMPTY_DISMISSED: Record<string, string> = {};

type OverviewTab = "all" | "attention";

/** Isolated minute subscription so relative-time ticks never re-render the overview. */
function OverviewRelativeTime({ timestamp }: { readonly timestamp: string }) {
  const m = useMessages();
  useNowMinute();
  const label = formatCompactRelativeTime(timestamp, m) || undefined;
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <time
            className="shrink-0 text-2xs tabular-nums text-muted-foreground"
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
        "mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-full border bg-background/60",
        badgeClass,
      )}
    >
      {tone === "warning" ? (
        <span className="text-2xs font-bold leading-none">!</span>
      ) : tone === "error" ? (
        <XIcon className="size-3" />
      ) : tone === "success" ? (
        <CheckIcon className="size-3" />
      ) : tone === "info" ? (
        <MoreHorizontalIcon className="size-3" />
      ) : (
        <ClockIcon className="size-2.5" />
      )}
    </span>
  );
}

/**
 * Persistent cross-Captain overview docked in the bottom-right corner of the
 * Agents workspace. Mounted once above the selected-thread outlet so switching
 * threads never unmounts, resets, or re-renders it. Collapsed by default so
 * only the compact header bar and needs-attention count appear until opened.
 */
export const AgentsOverviewPanel = memo(function AgentsOverviewPanel() {
  const gt = useGT();
  const m = useMessages();
  const navigate = useNavigate();
  const threads = useQuietThreadShells();
  const profiles = useAgentProfiles();
  const scheduledWakeKeys = useScheduledWakeThreadKeys();
  const [selectOverview] = useState(createAgentsOverviewSelector);
  const [open, setOpen] = useLocalStorage(OVERVIEW_OPEN_STORAGE_KEY, false, Schema.Boolean);
  const [tab, setTab] = useState<OverviewTab>("all");
  const [showHistory, setShowHistory] = useState(false);
  const [dismissed, setDismissed] = useLocalStorage(
    DISMISSED_OVERVIEW_STORAGE_KEY,
    EMPTY_DISMISSED,
    DISMISSED_OVERVIEW_SCHEMA,
  );
  const [storedDetailsWidth] = useLocalStorage(
    THREAD_DETAILS_CARD_WIDTH_STORAGE_KEY,
    null,
    STORED_WIDTH_SCHEMA,
  );

  const overview = selectOverview({
    threads,
    profiles,
    scheduledWakeKeys,
    dismissedSignatures: dismissed,
  });

  const attentionCount = overview.attentionItems.length;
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

  const openItemTarget = (item: AgentsOverviewItem) => {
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

  const dockStyle =
    storedDetailsWidth !== null
      ? ({
          "--agents-overview-width": `${Math.max(
            THREAD_DETAILS_CARD_DEFAULT_WIDTH,
            Math.min(560, storedDetailsWidth),
          )}px`,
        } as CSSProperties)
      : undefined;

  return (
    <aside className="agents-overview-dock" style={dockStyle} aria-label={gt`Overview`}>
      <section
        data-agents-overview-panel
        data-open={open || undefined}
        className="dropdown-glass isolate contain-paint flex min-h-0 flex-col overflow-hidden rounded-2xl"
      >
        <button
          type="button"
          aria-expanded={open}
          data-testid="agents-overview-toggle"
          onClick={() => setOpen((current) => !current)}
          className="flex w-full shrink-0 cursor-pointer items-center justify-between gap-2 px-3.5 py-2.5 text-left transition-colors hover:bg-accent/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        >
          <span className="flex min-w-0 items-center gap-2">
            <ActivityIcon aria-hidden="true" className="size-3.5 shrink-0 text-primary" />
            <span className="truncate text-xs font-semibold text-foreground">
              <T>Overview</T>
            </span>
          </span>
          <span className="flex shrink-0 items-center gap-2">
            {attentionCount > 0 ? (
              <span
                data-testid="agents-overview-attention-badge"
                className="inline-flex items-center gap-1 rounded-full bg-warning/15 px-2 py-0.5 text-2xs font-medium tabular-nums text-warning-foreground"
              >
                <span aria-hidden="true" className="size-1.5 rounded-full bg-warning" />
                {gt`${plural(
                  { count: attentionCount },
                  {
                    one: part`${{ count: attentionCount }} needs attention`,
                    other: part`${{ count: attentionCount }} need attention`,
                  },
                )}`}
              </span>
            ) : (
              <span className="inline-flex items-center gap-1.5 text-2xs tabular-nums text-muted-foreground">
                <span aria-hidden="true" className="size-1.5 rounded-full bg-success" />
                {overview.items.length > 0
                  ? gt`${plural(
                      { count: overview.items.length },
                      {
                        one: part`${{ count: overview.items.length }} captain`,
                        other: part`${{ count: overview.items.length }} captains`,
                      },
                    )}`
                  : gt`All clear`}
              </span>
            )}
            <ChevronRightIcon
              aria-hidden="true"
              className={cn(
                "size-3.5 shrink-0 text-muted-foreground transition-transform",
                open && "rotate-90",
              )}
            />
          </span>
        </button>

        {open && (
          <>
            <div
              role="tablist"
              aria-label={gt`Overview filter`}
              className="flex shrink-0 items-center gap-4 border-y border-border/65 px-3.5 pt-1.5"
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
                  "-mb-px cursor-pointer border-b-2 pb-1.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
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
                  "-mb-px cursor-pointer border-b-2 pb-1.5 text-xs font-medium tabular-nums transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                  !showHistory && tab === "attention"
                    ? "border-primary text-foreground"
                    : "border-transparent text-muted-foreground hover:text-foreground",
                )}
              >
                {attentionCount > 0
                  ? gt`Needs attention (${{ count: attentionCount }})`
                  : gt`Needs attention`}
              </button>
            </div>

            <ScrollArea scrollFade className="min-h-0 flex-1">
              {visibleItems.length === 0 ? (
                <p className="px-4 py-5 text-center text-xs text-muted-foreground">
                  {showHistory ? (
                    <T>No dismissed or settled activity yet.</T>
                  ) : tab === "attention" ? (
                    <T>All clear. No captains need attention.</T>
                  ) : (
                    <T>No active captains right now.</T>
                  )}
                </p>
              ) : (
                <ol className="m-0 list-none divide-y divide-border/50 px-3 py-1">
                  {visibleItems.map((item) => {
                    const summaryText = m(item.summary);
                    return (
                      <li
                        key={item.key}
                        data-overview-item-key={item.key}
                        data-overview-tone={item.tone}
                        className="group flex items-start gap-2.5 py-2"
                      >
                        <OverviewToneBadge tone={item.tone} />
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center justify-between gap-2">
                            <button
                              type="button"
                              onClick={() => openItemTarget(item)}
                              className="min-w-0 cursor-pointer truncate text-left text-xs font-semibold text-foreground hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                              dir={textDirection(item.title)}
                            >
                              {item.title}
                            </button>
                            <div className="flex shrink-0 items-center gap-1">
                              <OverviewRelativeTime timestamp={item.activityAt} />
                              {showHistory ? (
                                item.dismissed ? (
                                  <button
                                    type="button"
                                    aria-label={gt`Restore ${{ title: item.title }}`}
                                    onClick={() => restoreItem(item.key)}
                                    className="inline-flex size-5 cursor-pointer items-center justify-center rounded text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                                  >
                                    <RotateCcwIcon aria-hidden="true" className="size-3" />
                                  </button>
                                ) : null
                              ) : (
                                <button
                                  type="button"
                                  aria-label={gt`Dismiss ${{ title: item.title }}`}
                                  onClick={() => dismissItem(item)}
                                  className="inline-flex size-5 cursor-pointer items-center justify-center rounded text-muted-foreground opacity-60 transition-opacity hover:bg-accent hover:text-foreground hover:opacity-100 focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                                >
                                  <XIcon aria-hidden="true" className="size-3" />
                                </button>
                              )}
                            </div>
                          </div>
                          <p className="mt-0.5 truncate text-xs text-muted-foreground">
                            {summaryText}
                          </p>
                          {item.needsAttention && !showHistory && (
                            <div className="mt-1.5 flex items-center gap-2">
                              <Button
                                size="compact"
                                variant="default"
                                onClick={() => openItemTarget(item)}
                              >
                                {m(item.actionLabel)}
                              </Button>
                            </div>
                          )}
                        </div>
                      </li>
                    );
                  })}
                </ol>
              )}
            </ScrollArea>

            <footer className="shrink-0 border-t border-border/65 px-2 py-1">
              <button
                type="button"
                onClick={() => setShowHistory((current) => !current)}
                className="flex w-full cursor-pointer items-center justify-between rounded-lg px-2 py-1 text-xs font-medium text-muted-foreground transition-colors hover:bg-accent/60 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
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
          </>
        )}
      </section>
    </aside>
  );
});
