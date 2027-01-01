import {
  selectAgentsOverview,
  type AgentsOverviewItem,
  type AgentsOverviewTone,
} from "@t3tools/client-runtime/state/agents-overview";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import type { McpGatewayProfile } from "@t3tools/contracts/settings";
import { T, useGT, useMessages } from "gt-react-native";
import { useMemo, useState } from "react";
import { Linking, Pressable, View } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { cn } from "../../lib/cn";

type OverviewTab = "all" | "attention";

function toneSymbol(tone: AgentsOverviewTone): {
  readonly name: "exclamationmark.circle" | "xmark" | "checkmark" | "ellipsis" | "clock";
  readonly borderClass: string;
  readonly tintClass: string;
} {
  switch (tone) {
    case "warning":
      return {
        name: "exclamationmark.circle",
        borderClass: "border-warning-foreground",
        tintClass: "accent-warning-foreground",
      };
    case "error":
      return {
        name: "xmark",
        borderClass: "border-danger-foreground",
        tintClass: "accent-danger-foreground",
      };
    case "success":
      return {
        name: "checkmark",
        borderClass: "border-success-foreground",
        tintClass: "accent-success-foreground",
      };
    case "info":
      return {
        name: "ellipsis",
        borderClass: "border-primary",
        tintClass: "accent-primary",
      };
    case "muted":
      return {
        name: "clock",
        borderClass: "border-border",
        tintClass: "accent-icon-muted",
      };
  }
}

export function AgentsOverviewSection(props: {
  readonly threads: readonly EnvironmentThreadShell[];
  readonly profiles: readonly McpGatewayProfile[];
  readonly scheduledWakeKeys: ReadonlySet<string>;
  readonly onSelectThread: (thread: EnvironmentThreadShell) => void;
  readonly onExpandRunners: (parentKey: string) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const [tab, setTab] = useState<OverviewTab>("all");
  const [showHistory, setShowHistory] = useState(false);
  const [dismissed, setDismissed] = useState<Record<string, string>>({});

  const overview = useMemo(
    () =>
      selectAgentsOverview({
        threads: props.threads,
        profiles: props.profiles,
        scheduledWakeKeys: props.scheduledWakeKeys,
        dismissedSignatures: dismissed,
      }),
    [props.threads, props.profiles, props.scheduledWakeKeys, dismissed],
  );

  if (overview.items.length === 0 && overview.historyItems.length === 0) return null;

  const visibleItems = showHistory
    ? overview.historyItems
    : tab === "attention"
      ? overview.attentionItems
      : overview.items;

  const runPrimaryAction = (item: AgentsOverviewItem) => {
    if (item.pullRequestUrl !== null) {
      void Linking.openURL(item.pullRequestUrl);
      return;
    }
    if (item.actionKind === "view-runners") {
      props.onExpandRunners(item.key);
      return;
    }
    props.onSelectThread(item.targetThread);
  };

  return (
    <View className="mx-4 mt-4 overflow-hidden rounded-[20px] border border-border-subtle bg-card">
      <View className="flex-row items-center justify-between px-4 pb-2 pt-3.5">
        <View className="flex-row items-center gap-2">
          <SymbolView
            name="waveform"
            size={15}
            tintColorClassName="accent-primary"
            type="monochrome"
          />
          <Text className="text-sm font-t3-bold text-foreground">
            <T>Overview</T>
          </Text>
        </View>
        <View className="flex-row items-center gap-1.5">
          <View className="h-2 w-2 rounded-full bg-success-foreground" />
          <Text className="text-xs text-foreground-muted">
            <T>Live</T>
          </Text>
        </View>
      </View>

      <View className="flex-row gap-4 border-b border-border-subtle px-4">
        <Pressable
          accessibilityRole="tab"
          accessibilityState={{ selected: !showHistory && tab === "all" }}
          onPress={() => {
            setShowHistory(false);
            setTab("all");
          }}
          className={cn(
            "border-b-2 pb-2",
            !showHistory && tab === "all" ? "border-primary" : "border-transparent",
          )}
        >
          <Text
            className={cn(
              "text-xs font-t3-medium",
              !showHistory && tab === "all" ? "text-foreground" : "text-foreground-muted",
            )}
          >
            <T>All captains</T>
          </Text>
        </Pressable>
        <Pressable
          accessibilityRole="tab"
          accessibilityState={{ selected: !showHistory && tab === "attention" }}
          onPress={() => {
            setShowHistory(false);
            setTab("attention");
          }}
          className={cn(
            "border-b-2 pb-2",
            !showHistory && tab === "attention" ? "border-primary" : "border-transparent",
          )}
        >
          <Text
            className={cn(
              "text-xs font-t3-medium tabular-nums",
              !showHistory && tab === "attention" ? "text-foreground" : "text-foreground-muted",
            )}
          >
            {overview.attentionItems.length > 0
              ? gt`Needs attention (${{ count: overview.attentionItems.length }})`
              : gt`Needs attention`}
          </Text>
        </Pressable>
      </View>

      <View className="px-4 py-3">
        {visibleItems.length === 0 ? (
          <Text className="py-3 text-center text-xs text-foreground-muted">
            {showHistory ? (
              <T>No dismissed or settled activity yet.</T>
            ) : tab === "attention" ? (
              <T>All clear. No captains need attention.</T>
            ) : (
              <T>No active captains right now.</T>
            )}
          </Text>
        ) : (
          visibleItems.slice(0, 6).map((item, index, list) => {
            const symbol = toneSymbol(item.tone);
            const isLast = index === list.length - 1;
            return (
              <View key={item.key} className="flex-row gap-3">
                <View className="w-6 items-center">
                  <View
                    className={cn(
                      "h-6 w-6 items-center justify-center rounded-full border bg-screen",
                      symbol.borderClass,
                    )}
                  >
                    <SymbolView
                      name={symbol.name}
                      size={11}
                      tintColorClassName={symbol.tintClass}
                      type="monochrome"
                    />
                  </View>
                  {!isLast ? <View className="my-1 w-px flex-1 bg-border-subtle" /> : null}
                </View>
                <View className={cn("min-w-0 flex-1", !isLast && "pb-3.5")}>
                  <Pressable onPress={() => props.onSelectThread(item.thread)}>
                    <Text className="text-sm font-t3-bold text-foreground" numberOfLines={1}>
                      {item.title}
                    </Text>
                  </Pressable>
                  <Text className="mt-0.5 text-xs text-foreground-muted">{m(item.summary)}</Text>
                  <View className="mt-2 flex-row items-center gap-2.5">
                    <Pressable
                      accessibilityRole="button"
                      onPress={() => runPrimaryAction(item)}
                      className={cn(
                        "rounded-lg px-3 py-1.5 active:opacity-70",
                        item.tone === "warning" ? "bg-primary" : "border border-border bg-screen",
                      )}
                    >
                      <Text
                        className={cn(
                          "text-xs font-t3-medium",
                          item.tone === "warning" ? "text-primary-foreground" : "text-foreground",
                        )}
                      >
                        {m(item.actionLabel)}
                      </Text>
                    </Pressable>
                    {showHistory ? (
                      item.dismissed ? (
                        <Pressable
                          accessibilityRole="button"
                          onPress={() =>
                            setDismissed((current) =>
                              Object.fromEntries(
                                Object.entries(current).filter(
                                  ([candidate]) => candidate !== item.key,
                                ),
                              ),
                            )
                          }
                          className="px-1.5 py-1 active:opacity-60"
                        >
                          <Text className="text-xs text-foreground-muted">
                            <T>Restore</T>
                          </Text>
                        </Pressable>
                      ) : null
                    ) : (
                      <Pressable
                        accessibilityRole="button"
                        onPress={() =>
                          setDismissed((current) => ({ ...current, [item.key]: item.signature }))
                        }
                        className="px-1.5 py-1 active:opacity-60"
                      >
                        <Text className="text-xs text-foreground-muted">
                          <T>Dismiss</T>
                        </Text>
                      </Pressable>
                    )}
                  </View>
                </View>
              </View>
            );
          })
        )}
      </View>

      <Pressable
        accessibilityRole="button"
        onPress={() => setShowHistory((current) => !current)}
        className="flex-row items-center justify-between border-t border-border-subtle px-4 py-2.5 active:opacity-70"
      >
        <Text className="text-xs font-t3-medium text-foreground-muted">
          {showHistory ? <T>Back to live</T> : <T>View history</T>}
        </Text>
        <SymbolView
          name={showHistory ? "chevron.left" : "chevron.right"}
          size={11}
          tintColorClassName="accent-icon-muted"
          type="monochrome"
        />
      </Pressable>
    </View>
  );
}
