import { useLocation, useNavigate, useRouter, type AnyRouter } from "@tanstack/react-router";

import { withoutAssistantCitationHash } from "../../lib/assistantCitationNavigation";
import { resolveThreadRouteTarget, type ThreadRouteTarget } from "../../threadRoutes";

/** Settings and Usage open as modals over the last main-app view. */
export function isAppModalPage(pathname: string) {
  return (
    pathname === "/settings" ||
    pathname.startsWith("/settings/") ||
    pathname === "/usage" ||
    pathname === "/usage/"
  );
}

export function isAgentsPage(pathname: string) {
  return pathname === "/agents" || pathname.startsWith("/agents/");
}

/** The two ways to work: the Agents board, or the thread list and its chats. */
export type WorkspaceView = "agents" | "threads";

// Kept per window, so a reload on a utility page still returns to the view
// (and the chat) it was opened from.
const STORAGE_KEY = "t3code:main-app-location";

interface MainAppLocation {
  /** The latest main app URL, which a utility page's Back returns to. */
  href: string | null;
  view: WorkspaceView;
  /** The latest URL in each view, which switching views returns to. */
  hrefByView: Record<WorkspaceView, string | null>;
}

function readStoredLocation(): MainAppLocation {
  const empty: MainAppLocation = {
    href: null,
    view: "threads",
    hrefByView: { agents: null, threads: null },
  };
  try {
    const stored = window.sessionStorage.getItem(STORAGE_KEY);
    return stored ? { ...empty, ...(JSON.parse(stored) as Partial<MainAppLocation>) } : empty;
  } catch {
    return empty;
  }
}

let location: MainAppLocation | null = null;
const current = () => (location ??= readStoredLocation());

function store(next: MainAppLocation) {
  location = next;
  try {
    window.sessionStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  } catch {
    // Storage can be unavailable; the in-memory location still works.
  }
}

/**
 * Records that a chat opened on the thread route is shown in the threads view.
 * The route alone cannot tell: an agent chat opened there from the Agents view
 * moves to the Agents board instead.
 */
export function enterThreadsView(href: string) {
  store({ ...current(), view: "threads", hrefByView: { ...current().hrefByView, threads: href } });
}

export function readWorkspaceView(): WorkspaceView {
  return current().view;
}

export function isSidebarUtilityPage(pathname: string) {
  return (
    pathname.startsWith("/projects/") || /^\/(pull-requests|issues|workflows)\/?$/.test(pathname)
  );
}

// Pages the root route always renders without the app shell, so they are never
// a page to return to. Other paths seen before auth or on a prompt-link landing
// are still recorded; they are real app URLs, so returning to one is harmless.
const SHELL_LESS_PATHS = new Set(["/pair", "/connect-agent"]);

export function isShellLessPage(pathname: string) {
  return SHELL_LESS_PATHS.has(pathname);
}

const isImporterPage = (pathname: string) => /^\/welcome\/?$/.test(pathname);

interface AppModalReturnLocation {
  readonly href: string;
  readonly historyIndex: number;
  /** Whether the history entry is exactly `href`, so it can be stepped back to. */
  readonly isHistoryEntry: boolean;
  readonly threadTarget: ThreadRouteTarget | null;
  /** The project importer opened from Settings, directly over its entries. */
  readonly isImporterOverAppModal: boolean;
}
// Pages a modal can return to, in history order; the last one is under the current entry. A
// stack, because a page opened from a modal (the project importer) can be left back to that modal.
let appModalReturnLocations: AppModalReturnLocation[] = [];
let initialHistoryIndex = 0;
let appModalEntryKeys: string[] = [];
// Modal entries left as forward history when a modal closed on the document's first entry. Kept
// in session storage because going Back past that entry and Forward again reloads the document.
const DISMISSED_APP_MODAL_ENTRIES_KEY = "t3code:dismissed-app-modal-entries";

function readDismissedAppModalEntryKeys(): string[] {
  try {
    const keys: unknown = JSON.parse(
      sessionStorage.getItem(DISMISSED_APP_MODAL_ENTRIES_KEY) ?? "[]",
    );
    return Array.isArray(keys) ? keys.filter((key) => typeof key === "string") : [];
  } catch {
    return [];
  }
}

function dismissAppModalEntries(keys: readonly string[]) {
  const dismissed = [...readDismissedAppModalEntryKeys(), ...keys].slice(-50);
  try {
    sessionStorage.setItem(DISMISSED_APP_MODAL_ENTRIES_KEY, JSON.stringify(dismissed));
  } catch {}
}

/** Remembers where Settings, Usage, and the utility pages lead back to. */
export function startMainAppLocationTracking(router: AnyRouter): () => void {
  initialHistoryIndex = router.state.location.state.__TSR_index;
  appModalReturnLocations = [];
  const record = () => {
    const { pathname } = router.state.location;
    if (isShellLessPage(pathname)) return;
    const historyIndex = router.state.location.state.__TSR_index;
    // A page at or after this entry was replaced or left by going back, so it is no longer
    // under the current entry.
    let replacedImporterOverAppModal = false;
    while ((appModalReturnLocations.at(-1)?.historyIndex ?? Number.NaN) >= historyIndex) {
      const left = appModalReturnLocations.pop();
      if (left?.historyIndex === historyIndex && left.isImporterOverAppModal) {
        replacedImporterOverAppModal = true;
      }
    }
    if (isAppModalPage(pathname)) {
      const key = router.state.location.state.__TSR_key;
      if (key) appModalEntryKeys.push(key);
      return;
    }
    const isOverAppModal = appModalEntryKeys.length > 0;
    appModalEntryKeys = [];
    const returnLocation = appModalReturnLocations.at(-1);
    // Leaving the importer forward closes Settings too: step back to the page Settings opened
    // over and push again, so the modal's entries are dropped as when Settings closes.
    if (
      replacedImporterOverAppModal &&
      !isImporterPage(pathname) &&
      returnLocation?.isHistoryEntry &&
      returnLocation.historyIndex >= initialHistoryIndex
    ) {
      const { href } = router.state.location;
      const unsubscribe = router.history.subscribe(() => {
        unsubscribe();
        void router.navigate({ href });
      });
      router.history.go(returnLocation.historyIndex - historyIndex);
      return;
    }
    const href = withoutAssistantCitationHash(router.state.location.href);
    appModalReturnLocations.push({
      href,
      historyIndex,
      isHistoryEntry: href === router.state.location.href,
      threadTarget: resolveThreadRouteTarget(router.state.matches.at(-1)?.params ?? {}),
      isImporterOverAppModal: isOverAppModal && isImporterPage(pathname),
    });
    if (!isSidebarUtilityPage(pathname)) {
      const previous = current();
      const view = isAgentsPage(pathname)
        ? "agents"
        : /^\/[^/]+\/[^/]+$/.test(pathname) && !pathname.startsWith("/draft/")
          ? null
          : "threads";
      store({
        href,
        view: view ?? previous.view,
        hrefByView: view ? { ...previous.hrefByView, [view]: href } : previous.hrefByView,
      });
    }
  };
  record();
  // Forward onto a dismissed modal returns to the page it closed to instead of reopening it.
  const unsubscribeLoad = router.subscribe("onBeforeLoad", ({ fromLocation, toLocation }) => {
    const key = toLocation.state.__TSR_key;
    if (fromLocation && key && readDismissedAppModalEntryKeys().includes(key)) {
      router.history.go(fromLocation.state.__TSR_index - toLocation.state.__TSR_index);
    }
  });
  const unsubscribeResolved = router.subscribe("onResolved", record);
  return () => {
    unsubscribeLoad();
    unsubscribeResolved();
  };
}

/** The main app URL a utility page returns to: the last one visited, else the thread list. */
function readMainAppHref(): string {
  return current().href ?? "/";
}

/** The thread Settings or Usage opened over, for views mounted while the modal is open. */
export function getAppModalReturnThreadTarget() {
  return appModalReturnLocations.at(-1)?.threadTarget ?? null;
}

export function useNavigateToMainApp() {
  const navigate = useNavigate();
  return () => navigate({ href: readMainAppHref() });
}

/** Switches between the Agents board and the threads view, back to where each was left. */
export function useToggleWorkspaceView() {
  const navigate = useNavigate();
  const pathname = useLocation({ select: (location) => location.pathname });
  return (target?: WorkspaceView) => {
    const onAgents =
      isAgentsPage(pathname) ||
      ((isSidebarUtilityPage(pathname) || isAppModalPage(pathname)) &&
        readWorkspaceView() === "agents");
    const view = target ?? (onAgents ? "threads" : "agents");
    // Set first: a thread route reads the view to decide where an agent chat belongs.
    store({ ...current(), view });
    return navigate({
      href: current().hrefByView[view] ?? (view === "agents" ? "/agents" : "/"),
    });
  };
}

/** Leaves Settings or Usage for the page that opened it. */
export function useCloseAppModal() {
  const navigate = useNavigate();
  const router = useRouter();
  return () => {
    const returnLocation = appModalReturnLocations.at(-1);
    const href = returnLocation?.href ?? "/";
    const returnIndex = returnLocation?.isHistoryEntry ? returnLocation.historyIndex : Number.NaN;
    const steps = router.state.location.state.__TSR_index - returnIndex;
    // Written as a negated comparison so a missing (NaN) history index also falls back to
    // client navigation.
    if (!(returnIndex >= initialHistoryIndex && steps > 0))
      return navigate({ href, replace: true });
    // Stepping back past this document's first entry reloads the page, so return to that entry
    // itself: the modal stays a forward stop rather than becoming a duplicate back stop.
    if (returnIndex === initialHistoryIndex) {
      dismissAppModalEntries(appModalEntryKeys);
      return router.history.go(-steps);
    }
    // Go back to the entry before the return page and push it again: only a push drops the
    // modal's entries from forward history, and reusing the old entry avoids a duplicate stop.
    const unsubscribe = router.history.subscribe(() => {
      unsubscribe();
      void navigate({ href });
    });
    router.history.go(-(steps + 1));
  };
}
