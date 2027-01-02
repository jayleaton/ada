import { useAtomValue } from "@effect/atom-react";
import { useNavigation } from "@react-navigation/native";
import { groupEnvironments } from "@t3tools/client-runtime/environment-page";
import { pullRequestRoutingSummary } from "@t3tools/client-runtime/pull-request-routing-options";
import { useGT, useMessages } from "gt-react-native";
import { useRef, useState } from "react";
import { View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { ListRow } from "../../components/ui/ListRow";
import { RefreshControl } from "../../components/ui/RefreshControl";
import { ScreenScrollView as ScrollView } from "../../components/ui/ScreenScrollView";
import { environmentCatalog } from "../../connection/catalog";
import { useUniwindTheme } from "../../lib/useUniwindTheme";
import type { ConnectedEnvironmentSummary } from "../../state/remote-runtime-types";
import { useRemoteConnections } from "../../state/use-remote-environment-registry";
import { NetworkSection } from "../connection/NetworkSection";
import { SwipeableScrollGateProvider, useSwipeableScrollGate } from "../home/thread-swipe-actions";
import { applyShowcaseLocalEnvironmentDisplayUrls } from "../showcase/showcaseEnvironmentRows";
import { PullRequestGlyph } from "../pull-requests/pullRequestGlyphs";
import { SettingsScreen } from "./components/SettingsScreen";
import { SettingsSection } from "./components/SettingsSection";
import { EnvironmentListRow, useOpenSwipe } from "./EnvironmentListRows";
import { refreshServerUpdates, UpdateAllServersSection } from "./UpdateAllServersSection";

const SHOWCASE_ENABLED = process.env.EXPO_PUBLIC_SHOWCASE === "1";

/** Every saved machine once, pinned ones first. */
export function SettingsEnvironmentsRouteScreen() {
  const gt = useGT();
  const m = useMessages();
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  const { connectedEnvironments } = useRemoteConnections();
  const catalog = useAtomValue(environmentCatalog.catalogValueAtom);
  const permissions = useAtomValue(environmentCatalog.pullRequestRoutingPermissionsValueAtom);
  const headerIconColor = useUniwindTheme()["--color-icon"];
  const environments = SHOWCASE_ENABLED
    ? applyShowcaseLocalEnvironmentDisplayUrls(connectedEnvironments)
    : connectedEnvironments;
  const { pinned, others } = groupEnvironments(environments, ({ isPinned }) => isPinned);

  const [refreshing, setRefreshing] = useState(false);
  const refreshPendingRef = useRef(false);
  const refresh = async () => {
    if (refreshPendingRef.current) return;
    refreshPendingRef.current = true;
    setRefreshing(true);
    await refreshServerUpdates();
    refreshPendingRef.current = false;
    setRefreshing(false);
  };
  const openSwipe = useOpenSwipe();
  const { swipeEnabled, scrollGateHandlers } = useSwipeableScrollGate({
    onScrollBeginDrag: openSwipe.close,
  });
  const add = () => navigation.navigate("SettingsEnvironmentNew");
  const row = (environment: ConnectedEnvironmentSummary) => (
    <EnvironmentListRow
      key={environment.environmentId}
      environment={environment}
      swipe={openSwipe.handlers}
      onOpen={() =>
        navigation.navigate("SettingsEnvironmentDetail", {
          environmentId: environment.environmentId,
        })
      }
    />
  );

  return (
    <SettingsScreen
      title={gt`Environments`}
      actions={[
        {
          accessibilityLabel: gt`Add environment`,
          icon: "plus",
          tintColor: headerIconColor,
          onPress: add,
        },
      ]}
    >
      <SwipeableScrollGateProvider enabled={swipeEnabled}>
        <ScrollView
          alwaysBounceVertical
          contentInsetAdjustmentBehavior="automatic"
          showsVerticalScrollIndicator={false}
          className="flex-1"
          contentContainerClassName="gap-6 px-5 pt-4"
          contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 18) + 18 }}
          {...scrollGateHandlers}
          refreshControl={
            environments.length > 0 ? (
              <RefreshControl refreshing={refreshing} onRefresh={() => void refresh()} />
            ) : undefined
          }
        >
          {environments.length === 0 ? <NoEnvironments onAdd={add} /> : null}
          <UpdateAllServersSection />
          {pinned.length === 0 ? null : (
            <SettingsSection
              separated
              title={gt({ context: "section heading for pinned environments" })`Pinned`}
            >
              {pinned.map(row)}
            </SettingsSection>
          )}
          {others.length === 0 ? null : (
            <SettingsSection separated title={gt`On this device`}>
              {others.map(row)}
            </SettingsSection>
          )}
          <NetworkSection />
          {catalog.entries.size < 2 ? null : (
            <SettingsSection
              title={gt({ context: "section of settings for every machine" })`All environments`}
            >
              <ListRow
                icon={PullRequestGlyph.pullRequest}
                label={gt`Pull request routing`}
                detail={pullRequestRoutingSummary(catalog.entries.values(), permissions, m)}
                oneLine
                onPress={() => navigation.navigate("SettingsPullRequestRouting")}
              />
            </SettingsSection>
          )}
        </ScrollView>
      </SwipeableScrollGateProvider>
    </SettingsScreen>
  );
}

function NoEnvironments(props: { readonly onAdd: () => void }) {
  const gt = useGT();
  return (
    <View className="items-center gap-2 pt-16">
      <View className="mb-1 size-[72px] items-center justify-center rounded-[18px] border-continuous bg-grouped-card">
        <SymbolView
          name="server.rack"
          size={34}
          tintColorClassName="accent-icon-muted"
          type="monochrome"
        />
      </View>
      <Text className="text-xl font-t3-bold text-foreground">{gt`No machines yet`}</Text>
      <Text className="mb-2 text-center text-base text-foreground-muted">
        {gt`Add the computer where your agents run.`}
      </Text>
      <View className="self-center">
        <Button label={gt`Add environment`} tone="contrast" onPress={props.onAdd} />
      </View>
    </View>
  );
}
