import type { DesktopAppBranding } from "@t3tools/contracts/ipc";
import { releaseChannelOf } from "@t3tools/shared/releaseResource";
import {
  formatAppDisplayName,
  resolveHostedAppChannelLabel,
  resolveWebAppStageLabel,
} from "./branding.logic";
import { APP_NAME, MOBILE_APP_STORE_LINKS } from "@t3tools/shared/branding";

function readInjectedDesktopAppBranding(): DesktopAppBranding | null {
  if (typeof window === "undefined") {
    return null;
  }

  return window.desktopBridge?.getAppBranding() ?? null;
}

const injectedDesktopAppBranding = readInjectedDesktopAppBranding();
const hostedAppChannel = import.meta.env.VITE_HOSTED_APP_CHANNEL?.trim().toLowerCase();

export const HOSTED_APP_CHANNEL =
  hostedAppChannel === "latest" || hostedAppChannel === "nightly" ? hostedAppChannel : null;
export const HOSTED_APP_CHANNEL_LABEL = resolveHostedAppChannelLabel(HOSTED_APP_CHANNEL);
export const APP_BASE_NAME = injectedDesktopAppBranding?.baseName ?? APP_NAME;
export const APP_STAGE_LABEL =
  injectedDesktopAppBranding?.stageLabel ??
  resolveWebAppStageLabel({
    hostedAppChannel: HOSTED_APP_CHANNEL,
    development: import.meta.env.DEV,
  });
export const APP_DISPLAY_NAME =
  injectedDesktopAppBranding?.displayName ??
  formatAppDisplayName({ baseName: APP_BASE_NAME, stageLabel: APP_STAGE_LABEL });
export const APP_VERSION = import.meta.env.APP_VERSION || "0.0.0";
// PR previews can't mark themselves in APP_VERSION without breaking the version-skew check against the server.
export const RELEASE_CHANNEL =
  import.meta.env.DEV || import.meta.env.VITE_RELEASE_CHANNEL === "dev"
    ? "dev"
    : import.meta.env.VITE_RELEASE_CHANNEL === "preview"
      ? "preview"
      : releaseChannelOf(APP_VERSION);
export const DESKTOP_DOWNLOAD_URL = "https://github.com/jayleaton/ada/releases";
export const MOBILE_APP_STORES = [
  {
    platform: "ios" as const,
    label: "iPhone and iPad",
    store: "App Store",
    url: MOBILE_APP_STORE_LINKS.ios,
  },
  {
    platform: "android" as const,
    label: "Android",
    store: "Google Play",
    url: MOBILE_APP_STORE_LINKS.android,
  },
].flatMap(({ url, ...store }) => (url === null ? [] : [{ ...store, url }]));
