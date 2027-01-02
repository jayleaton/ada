import type { UpdateCheckItem } from "@t3tools/client-runtime/update-check";
import type { DesktopBridge, DesktopUpdateState } from "@t3tools/contracts/ipc";
import { getMessages } from "gt-react";
import type { CSSProperties } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { AppAtomRegistryProvider } from "~/rpc/atomRegistry";
import { act, render, stubGlobal } from "../../../test/render";
import { ConfirmDialogHost } from "../ConfirmDialogHost";
import { Sidebar, SidebarProvider } from "../ui/sidebar";
import { SidebarChromeFooter } from "./SidebarChrome";
import { UpdateButton, SidebarUpdatePill } from "./SidebarUpdatePill";
import type { UpdateEverythingRow } from "./updateEverything.logic";
import { toastManager } from "../ui/toast";
import { setUpdateEverythingRun } from "./updateEverythingRun";

const mocks = vi.hoisted(() => {
  const listeners = new Set<() => void>();
  return {
    update: null as DesktopUpdateState | null,
    hasUpdates: false,
    rows: [] as ReadonlyArray<UpdateEverythingRow>,
    checkEnvironments: (): Promise<UpdateCheckItem[]> => Promise.resolve([]),
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    notify: () => {
      for (const listener of listeners) listener();
    },
  };
});
vi.mock("../../state/desktopUpdate", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../state/desktopUpdate")>()),
  useDesktopUpdateState: (await import("react")).useSyncExternalStore.bind(
    null,
    mocks.subscribe,
    () => mocks.update,
  ),
}));
// The pill only renders in the desktop app.
vi.mock("../../env", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../env")>()),
  isElectron: true,
}));
vi.mock("./useUpdateEverything", () => ({
  useUpdateEverything: () => ({
    hasUpdates: mocks.hasUpdates,
    hasRefusedServer: false,
    summary: "Update everything",
    version: null,
    providerCount: 0,
    rows: mocks.rows,
    machines: [],
    restarts: [],
    uncheckedProvidersNote: null,
  }),
}));
vi.mock("../ProviderUpdatesAction", () => ({
  useCheckEnvironmentUpdates: () => mocks.checkEnvironments,
}));
vi.mock("../../state/environments", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../state/environments")>()),
  usePullRequestsSupported: () => true,
  useIssuesSupported: () => true,
}));

function nightlyUpdate(releaseNotes: DesktopUpdateState["releaseNotes"]): DesktopUpdateState {
  return {
    enabled: true,
    status: "available",
    channel: "nightly",
    currentVersion: "0.0.50-nightly.1",
    hostArch: "arm64",
    appArch: "arm64",
    runningUnderArm64Translation: false,
    availableVersion: "0.0.50-nightly.2",
    downloadedVersion: null,
    releaseNotes,
    omittedReleaseCount: 0,
    downloadPercent: null,
    checkedAt: null,
    message: null,
    errorContext: null,
    canRetry: false,
  };
}

function setup(
  update: DesktopUpdateState | null,
  {
    hasUpdates = false,
    rows = [],
    checkEnvironments = () => Promise.resolve([]),
  }: {
    hasUpdates?: boolean;
    rows?: ReadonlyArray<UpdateEverythingRow>;
    checkEnvironments?: () => Promise<UpdateCheckItem[]>;
  } = {},
) {
  mocks.update = update;
  mocks.hasUpdates = hasUpdates;
  mocks.rows = rows;
  mocks.checkEnvironments = checkEnvironments;
  delete window.desktopBridge;
  setUpdateEverythingRun(() => null);
}

function publish(update: DesktopUpdateState | null) {
  return act(() => {
    mocks.update = update;
    mocks.notify();
  });
}

describe("SidebarUpdatePill update everything", () => {
  it("checks this app too, so a newer build joins the update", async () => {
    const upToDate = {
      ...nightlyUpdate([]),
      status: "up-to-date",
      availableVersion: null,
    } as const;
    setup(upToDate, { hasUpdates: true });
    const checkForUpdate = vi.fn(async () => ({ checked: true, state: upToDate }));
    window.desktopBridge = { checkForUpdate } as Partial<DesktopBridge> as DesktopBridge;
    await using screen = await render(<SidebarUpdatePill />);

    await userEvent.click(screen.getByRole("button", { name: "Update everything" }));
    await vi.waitFor(() => expect(checkForUpdate).toHaveBeenCalledTimes(1));
  });

  it("shows skipped provider machines and reasons right away without marking Ada skipped", async () => {
    setup(null, {
      hasUpdates: true,
      rows: [
        {
          environmentId: EnvironmentId.make("studio"),
          label: "Studio-01",
          app: null,
          skipped: null,
          providerSkipped: "Antigravity needs a manual update",
          providers: ["Codex"],
        },
        {
          environmentId: EnvironmentId.make("dev-box"),
          label: "dev-box",
          app: null,
          skipped: null,
          providerSkipped: "no permission to update providers (grant Manage providers)",
          providers: [],
        },
      ],
    });
    await using screen = await render(<SidebarUpdatePill />);
    await userEvent.click(screen.getByRole("button", { name: "Update everything" }));

    await expect.element(page.getByText("Antigravity needs a manual update")).toBeVisible();
    await expect
      .element(page.getByText("no permission to update providers (grant Manage providers)"))
      .toBeVisible();
    const table = page.getByRole("table");
    const studioRow = table.getByRole("row", { name: /Studio-01/ });
    await expect.element(studioRow.getByText("Skipped")).not.toBeInTheDocument();
  });

  it("avoids an empty 0-machine table and disables Update when only skipped machines remain", async () => {
    setup(null, {
      hasUpdates: true,
      rows: [
        {
          environmentId: null,
          label: "Remote box",
          app: null,
          skipped: "not connected",
          providers: [],
        },
      ],
    });
    await using screen = await render(<SidebarUpdatePill />);
    await userEvent.click(screen.getByRole("button", { name: "Update everything" }));

    await expect.element(page.getByText("Nothing to update")).toBeVisible();
    await expect.element(page.getByText("1 skipped")).toBeVisible();
    await expect.element(page.getByText("Update 0 machines?")).not.toBeInTheDocument();
    await expect.element(page.getByRole("table")).not.toBeInTheDocument();
    await expect.element(page.getByRole("button", { name: "Update", exact: true })).toBeDisabled();
  });
});

describe("SidebarUpdatePill check", () => {
  it("re-enables when a check settles while the spin animation is paused", async () => {
    setup({ ...nightlyUpdate([]), status: "checking", availableVersion: null });
    // Off-screen, the spin stays paused and never fires the iteration event that ends its latch.
    await using screen = await render(
      <div style={{ position: "fixed", top: -2000 }}>
        <SidebarUpdatePill />
      </div>,
    );
    const checking = screen.getByRole("button", { name: "Checking for updates…" });
    await expect.element(checking).toHaveAttribute("aria-disabled", "true");

    await publish({ ...nightlyUpdate([]), status: "up-to-date", availableVersion: null });
    const idle = screen.getByRole("button", { name: "Check for updates" });
    await expect.element(idle).not.toHaveAttribute("aria-disabled");

    await publish(nightlyUpdate([]));
    const available = screen.getByRole("button", {
      name: "Update 0.0.50-nightly.2 ready to download",
    });
    await expect.element(available).not.toHaveAttribute("aria-disabled");
    await expect.element(available).toHaveAttribute("data-update-state", "available");
  });

  it("offers the update the app check found while providers are still checking", async () => {
    const upToDate = {
      ...nightlyUpdate([]),
      status: "up-to-date",
      availableVersion: null,
    } as const;
    setup(upToDate, { checkEnvironments: () => new Promise<UpdateCheckItem[]>(() => {}) });
    window.desktopBridge = {
      checkForUpdate: async () => {
        await publish(nightlyUpdate([]));
        return { checked: true, state: nightlyUpdate([]) };
      },
    } as Partial<DesktopBridge> as DesktopBridge;
    await using screen = await render(<SidebarUpdatePill />);

    await userEvent.click(screen.getByRole("button", { name: "Check for updates" }));
    const available = screen.getByRole("button", {
      name: "Update 0.0.50-nightly.2 ready to download",
    });
    await expect.element(available).toHaveAttribute("data-update-state", "available");
    await expect.element(available).not.toHaveAttribute("aria-disabled");
  });

  it("checks servers and providers without the desktop app's updater", async () => {
    setup(null);
    const checkEnvironments = vi.fn(async () => [
      {
        subject: "Codex on studio",
        result: { status: "available", version: "1.1.0" },
      } satisfies UpdateCheckItem,
    ]);
    mocks.checkEnvironments = checkEnvironments;
    await using screen = await render(<SidebarUpdatePill />);
    using toast = vi.spyOn(toastManager, "add");

    await userEvent.click(screen.getByRole("button", { name: "Check for updates" }));
    await vi.waitFor(() =>
      expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Updates available" })),
    );
    expect(checkEnvironments).toHaveBeenCalledTimes(1);
  });

  it("can check again when the app is up to date but a provider check hangs", async () => {
    const upToDate = {
      ...nightlyUpdate([]),
      status: "up-to-date",
      availableVersion: null,
    } as const;
    setup(upToDate, { checkEnvironments: () => new Promise<UpdateCheckItem[]>(() => {}) });
    const checkForUpdate = vi.fn(async () => ({ checked: true, state: upToDate }));
    window.desktopBridge = { checkForUpdate } as Partial<DesktopBridge> as DesktopBridge;
    await using screen = await render(<SidebarUpdatePill />);

    await userEvent.click(screen.getByRole("button", { name: "Check for updates" }));
    await vi.waitFor(() => expect(checkForUpdate).toHaveBeenCalledTimes(1));
    const checking = screen.getByRole("button", { name: "Checking for updates…" });
    await expect.element(checking).not.toHaveAttribute("aria-disabled");

    await userEvent.click(checking);
    await vi.waitFor(() => expect(checkForUpdate).toHaveBeenCalledTimes(2));
  });
});

describe("UpdateButton update run", () => {
  it("shows a finished run's failure and lets it be dismissed", async () => {
    setup(nightlyUpdate([]));
    setUpdateEverythingRun(() => ({
      localVersion: null,
      phase: "updating",
      restartAt: null,
      machines: [
        {
          environmentId: EnvironmentId.make("studio"),
          label: "studio",
          updatesProviders: true,
          server: null,
          handedOffVersion: null,
          startedAt: 0,
          result: "failed",
          failure: "Claude did not update",
          providerFailure: null,
        },
      ],
    }));
    await using screen = await render(
      <AppAtomRegistryProvider>
        <UpdateButton />
      </AppAtomRegistryProvider>,
    );

    const failed = screen.getByRole("button", { name: "studio failed" });
    await expect.element(failed).not.toHaveAttribute("aria-disabled");
    await userEvent.click(failed);
    await expect.element(page.getByText("Claude did not update")).toBeVisible();
    await userEvent.click(page.getByRole("button", { name: "Dismiss" }));

    await expect
      .element(screen.getByRole("button", { name: "Update 0.0.50-nightly.2 ready to download" }))
      .not.toHaveAttribute("aria-disabled");
  });

  it("lets the header leave the wait for an offline handed-off server", async () => {
    setup(nightlyUpdate([]));
    setUpdateEverythingRun(() => ({
      localVersion: null,
      phase: "updating",
      restartAt: null,
      machines: [
        {
          environmentId: EnvironmentId.make("offline"),
          label: "offline",
          updatesProviders: false,
          server: null,
          handedOffVersion: "0.0.50-nightly.2",
          startedAt: 0,
          result: null,
          failure: null,
          providerFailure: null,
        },
      ],
    }));
    await using screen = await render(
      <AppAtomRegistryProvider>
        <UpdateButton />
      </AppAtomRegistryProvider>,
    );

    await userEvent.click(screen.getByRole("button", { name: /^offline restarting/ }));
    await userEvent.click(page.getByRole("button", { name: "Hide" }));

    await expect
      .element(screen.getByRole("button", { name: "Update 0.0.50-nightly.2 ready to download" }))
      .not.toHaveAttribute("aria-disabled");
  });
});

describe("SidebarUpdatePill install", () => {
  it("moves the release notes into the install dialog when a screen reader opens it", async () => {
    setup({
      ...nightlyUpdate([
        { version: "0.0.50-nightly.2", items: ["Faster sidebar scrolling."], totalItems: 1 },
      ]),
      status: "downloaded",
      downloadedVersion: "0.0.50-nightly.2",
    });
    using _bridge = stubGlobal("desktopBridge", { getLocalEnvironmentBootstraps: () => [] });
    await using screen = await render(
      <>
        <SidebarUpdatePill />
        <ConfirmDialogHost />
      </>,
    );
    // Already loaded in the running app, where the dialog takes focus right after the press.
    await getMessages();
    await userEvent.tab();
    await expect.element(page.getByText("Faster sidebar scrolling.")).toBeVisible();

    // Screen readers turn Enter into a whole pointer press. Base UI ignores focus moves until its
    // 0 ms pointerdown timer fires, and in the app the dialog takes focus before that.
    const setTimeout = window.setTimeout;
    using _timers = vi
      .spyOn(window, "setTimeout")
      .mockImplementation(((run: () => void, ms?: number) =>
        setTimeout(run, ms || 250)) as typeof window.setTimeout);
    const button = screen.getByRole("button", { name: /restart and install/ }).element();
    button.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, pointerType: "mouse" }));
    button.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, detail: 1 }));
    button.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, detail: 1 }));
    button.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));

    await expect.element(page.getByRole("button", { name: "Confirm" })).toHaveFocus();
    const notes = page.getByText("Faster sidebar scrolling.");
    await expect
      .element(
        page
          .getByRole("region", { name: "Update release notes" })
          .getByText("Faster sidebar scrolling."),
      )
      .toBeVisible();
    await expect.element(notes).toHaveLength(1);
  });
});

describe("SidebarChromeFooter at the narrowest sidebar", () => {
  it.each([
    ["one update button", "up-to-date", 6],
    ["the manual update notice and Update everything", "manual", 7],
  ] as const)("keeps every button inside with %s", async (_, status, count) => {
    await page.viewport(1280, 800);
    setup({ ...nightlyUpdate([]), status }, { hasUpdates: true });
    await using screen = await render(
      <SidebarProvider style={{ "--sidebar-width": "13rem" } as CSSProperties}>
        <Sidebar>
          <SidebarChromeFooter isElectron />
        </Sidebar>
      </SidebarProvider>,
    );
    const last = screen.getByRole("button", { name: "Update everything" });
    await expect.element(last).toBeVisible();
    const footer = last.element().closest('[data-sidebar="footer"]')!;
    expect(footer.querySelectorAll("button")).toHaveLength(count);
    expect(last.element().getBoundingClientRect().right).toBeLessThanOrEqual(
      footer.getBoundingClientRect().right,
    );
  });
});
