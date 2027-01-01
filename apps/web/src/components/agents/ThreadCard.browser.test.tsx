import { presentThreadShell } from "@t3tools/client-runtime/state/shell";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { EnvironmentId, ProjectId, ThreadId, RunId } from "@t3tools/contracts/baseSchemas";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vite-plus/test";

import { act, render } from "../../../test/render";
import { v2ThreadShell } from "./agents.testFixtures";
const openPrLink = vi.hoisted(() => vi.fn((event: MouseEvent) => event.preventDefault()));
vi.mock("../../state/environments", () => ({
  useEnvironmentConnected: () => true,
  useEnvironmentMachineKind: () => "server",
  useEnvironmentResolvedLabel: () => "Machine",
}));
vi.mock("../../state/server", async () => {
  const Atom = await import("effect/reactivity/Atom");
  const providers = Atom.make([]);
  return { providersIgnoringCheckedAtAtom: () => providers };
});
const liveTimestamp = vi.hoisted(() => ({ value: null as string | null }));
vi.mock("../../state/entities", () => ({
  useProject: () => ({ title: "Project" }),
  useThreadShellSelector: () => liveTimestamp.value,
}));
vi.mock("../../lib/openPullRequestLink", () => ({ useOpenPrLink: () => openPrLink }));
vi.mock("../ThreadStatusIndicators", () => ({
  useLinkedThreadPullRequest: () => null,
  prStatusIndicator: () => null,
  linkedPullRequestSnapshotStatus: () => null,
}));
import { ThreadCard } from "./ThreadCard";
import type { AgentCardChildren } from "./agents.logic";

const renderCard = (ui: ReactNode) => {
  vi.clearAllMocks();
  return render(ui, { router: "/agents" });
};

describe("agent card PR navigation", () => {
  it.each(["linkedPullRequest", "branchPullRequest", "pullRequests"] as const)(
    "folds %s inside the expanded dropdown and opens it even while PR details are unavailable",
    async (field) => {
      localStorage.removeItem("t3code:sidebar:expanded-parents");
      const reference = {
        projectId: ProjectId.make("project"),
        repository: "owner/repo",
        number: 42,
        url: "https://github.com/owner/repo/pull/42",
      };
      const thread = {
        ...presentThreadShell(EnvironmentId.make("remote"), v2ThreadShell),
        id: ThreadId.make("chat"),
        environmentId: EnvironmentId.make("remote"),
        projectId: reference.projectId,
        title: "Agent chat",
        updatedAt: "2026-09-10T00:00:00Z",
        settledAt: null,
        ...(field === "pullRequests"
          ? {
              pullRequests: [42, 43].map((number) => ({
                host: "github.com",
                repository: "owner/repo",
                number,
                url: `https://github.com/owner/repo/pull/${number}`,
                source: "agent" as const,
                linkedAt: "2026-09-10T00:00:00Z",
                snapshot: null,
                stack: null,
              })),
            }
          : { [field]: reference }),
      } satisfies EnvironmentThreadShell;
      await using screen = await renderCard(<ThreadCard thread={thread} onContextMenu={vi.fn()} />);
      const { container } = screen;
      // Collapsed card has no standalone PR row or machine/repo line.
      expect(container.querySelector(".agent-thread-prs-toggle")).toBeNull();
      expect(container.querySelector(".agent-thread-expanded-meta")).toBeNull();
      expect(container.querySelector(`a[href="${reference.url}"]`)).toBeNull();

      // Expand the card dropdown: machine/repo + folded Pull requests row appear.
      const cardToggle = container.querySelector<HTMLButtonElement>(
        '[data-testid="agent-child-runs-toggle"]',
      )!;
      await act(async () => cardToggle.click());
      expect(container.querySelector(".agent-thread-expanded-meta")?.textContent).toContain(
        "Machine/Project",
      );
      const toggle = container.querySelector<HTMLButtonElement>(".agent-thread-prs-toggle")!;
      expect(toggle.textContent).toContain("Pull requests");
      expect(toggle.querySelector(".agent-thread-prs-count")?.textContent).toBe(
        field === "pullRequests" ? "2" : "1",
      );
      expect(toggle.getAttribute("aria-expanded")).toBe("false");

      await act(async () => toggle.click());
      expect(toggle.getAttribute("aria-expanded")).toBe("true");
      const link = container.querySelector<HTMLAnchorElement>(`a[href="${reference.url}"]`)!;
      expect(link).not.toBeNull();
      if (field === "pullRequests")
        expect(
          container.querySelector('a[href="https://github.com/owner/repo/pull/43"]'),
        ).not.toBeNull();
      await act(async () => link.click());
      expect(openPrLink).toHaveBeenCalledWith(
        expect.anything(),
        reference.url,
        undefined,
        thread.environmentId,
      );
      await act(async () => toggle.click());
      expect(container.querySelector(`a[href="${reference.url}"]`)).toBeNull();
    },
  );
});

describe("agent card linked chats", () => {
  const parent = presentThreadShell(EnvironmentId.make("remote"), v2ThreadShell);
  const child = (id: string, overrides: Partial<EnvironmentThreadShell> = {}) => ({
    thread: {
      ...parent,
      id: ThreadId.make(id),
      title: id,
      profileSnapshot: {
        profileId: "cody",
        profileName: "Cody",
        revision: 1,
        effectiveSource: {
          modelSelection: "profile",
          runtimeMode: "profile",
          interactionMode: "profile",
          reasoningEffort: "profile",
        },
      } satisfies EnvironmentThreadShell["profileSnapshot"],
      parentThreadId: parent.id,
      lineage: {
        rootThreadId: parent.id,
        parentThreadId: parent.id,
        relationshipToParent: null,
      },
      ...overrides,
    },
    depth: 0,
  });
  const runtime = (status: "completed" | "running") => ({
    status,
    activeRunId: null,
    providerInstanceId: parent.providerInstanceId,
    providerName: null,
    lastError: null,
    updatedAt: "2026-09-10T00:00:00Z",
  });
  // Finished after the last visit, so its row says Done.
  const done = {
    runtime: runtime("completed"),
    lastVisitedAt: "2026-09-09T00:00:00Z",
    latestRun: {
      runId: RunId.make("run"),
      status: "completed",
      requestedAt: "2026-09-10T00:00:00Z",
      startedAt: "2026-09-10T00:00:00Z",
      completedAt: "2026-09-10T00:01:00Z",
      assistantMessageId: null,
    },
  } satisfies Partial<EnvironmentThreadShell>;
  const runs: AgentCardChildren<EnvironmentThreadShell> = {
    live: [
      child("Waiting worker", { hasPendingUserInput: true }),
      child("Running worker", { runtime: runtime("running") }),
      ...Array.from({ length: 20 }, (_, index) => child(`Finished worker ${index}`, done)),
    ],
    settled: [
      child("mcp:launch:settled", { title: "Settled worker", settledAt: "2026-09-10T00:00:00Z" }),
    ],
  };

  it("collapses children to runner dots and counts, then progressively lists them with machine info", async () => {
    // The open state persists per device; start every run collapsed.
    localStorage.removeItem("t3code:sidebar:expanded-parents");
    await using screen = await renderCard(
      <ThreadCard thread={parent} childRuns={runs} onContextMenu={vi.fn()} />,
    );
    const { container } = screen;
    const summary = container.querySelector<HTMLButtonElement>(
      '[data-testid="agent-child-runs-toggle"]',
    )!;
    const titles = () =>
      [...container.querySelectorAll(".agent-thread-child-title")].map(
        (title) => title.textContent,
      );
    const moreButton = () =>
      container.querySelector<HTMLButtonElement>(".agent-thread-children-toggle");
    const avatars = () => [...container.querySelectorAll<HTMLAnchorElement>(".agent-child-avatar")];
    expect(summary.getAttribute("aria-expanded")).toBe("false");
    expect(summary.getAttribute("aria-label")).toBe(
      "23 child chats: 1 needs input · 1 running · 21 done",
    );
    expect(summary.textContent).toBe("1 needs input · 1 running · 21 done");
    expect(titles()).toHaveLength(0);
    // Most urgent first, capped at five, the rest as +N; none of them sit inside the toggle.
    expect(avatars().map((avatar) => avatar.getAttribute("aria-label"))).toEqual([
      "Cody · Waiting worker · Input",
      "Cody · Running worker · Working",
      ...Array.from({ length: 3 }, (_, index) => `Cody · Finished worker ${index} · Done`),
    ]);
    expect(container.querySelector(".agent-child-avatars-more")?.textContent).toBe("+18");
    expect(avatars().some((avatar) => summary.contains(avatar))).toBe(false);
    await act(async () => avatars()[0]!.click());
    expect(decodeURIComponent(screen.router!.state.location.pathname)).toBe(
      `/agents/${parent.environmentId}/Waiting worker`,
    );
    expect(summary.getAttribute("aria-expanded")).toBe("false");
    // The closed list still shows the open child chat's row, marked current.
    expect(titles()).toEqual(["Waiting worker"]);
    expect(
      container.querySelector('.agent-thread-child[data-current="true"]')?.textContent,
    ).toContain("Waiting worker");
    await act(async () => summary.click());
    expect(summary.getAttribute("aria-expanded")).toBe("true");
    // Machine/repo info appears inside the expanded dropdown right above runners.
    expect(container.querySelector(".agent-thread-expanded-meta")?.textContent).toContain(
      "Machine/Project",
    );
    // Initial expanded slice shows active runners + 1 completed runner, folding the rest.
    expect(titles()).toEqual(["Waiting worker", "Running worker", "Finished worker 0"]);
    expect(moreButton()?.textContent).toBe("Show 20 more runners");
    await act(async () => moreButton()!.click());
    expect(titles()).toHaveLength(23);
    expect(container.textContent).toContain("Settled worker");
    expect(moreButton()?.textContent).toBe("Show fewer runners");
    await act(async () => moreButton()!.click());
    expect(titles()).toEqual(["Waiting worker", "Running worker", "Finished worker 0"]);
    await act(async () => summary.click());
    expect(titles()).toEqual(["Waiting worker"]);
    // Ids like `mcp:launch:…` are percent-encoded in the path; the row still marks current.
    await act(() =>
      screen.router!.navigate({
        to: "/agents/$environmentId/$threadId",
        params: { environmentId: parent.environmentId, threadId: "mcp:launch:settled" },
      }),
    );
    expect(titles()).toEqual(["Settled worker"]);
    // The open list keeps it pinned while the overflow stays folded.
    await act(async () => summary.click());
    expect(titles().filter((title) => title === "Settled worker")).toHaveLength(1);
    expect(
      container.querySelector('.agent-thread-child[data-current="true"]')?.textContent,
    ).toContain("Settled worker");
  });

  it("raises link cards from deep inside a closed list", async () => {
    localStorage.removeItem("t3code:sidebar:expanded-parents");
    const tree: AgentCardChildren<EnvironmentThreadShell> = {
      live: [
        child("Lead"),
        {
          ...child("Linker", { hasPendingUserInput: true, hasPendingUserOnlyInput: true }),
          depth: 1,
        },
      ],
      settled: [],
    };
    await using screen = await renderCard(
      <ThreadCard thread={parent} childRuns={tree} onContextMenu={vi.fn()} />,
    );
    expect(screen.container.querySelectorAll(".agent-thread-child")).toHaveLength(0);
    expect(
      [...screen.container.querySelectorAll(".agent-thread-awaiting-row")].map((row) =>
        row.getAttribute("aria-label"),
      ),
    ).toEqual(["Linker needs a link or secret from you"]);
  });
});

describe("agent card context menu and settle placement", () => {
  const topLevel = {
    ...presentThreadShell(EnvironmentId.make("remote"), v2ThreadShell),
    id: ThreadId.make("chat"),
    environmentId: EnvironmentId.make("remote"),
    title: "Agent chat",
    updatedAt: "2026-09-10T00:00:00Z",
    settledAt: null,
  } satisfies EnvironmentThreadShell;

  it("omits an inline settle button on the card face and keeps keyboard context menu access", async () => {
    const onContextMenu = vi.fn(async () => {});
    await using screen = await renderCard(
      <ThreadCard thread={topLevel} onContextMenu={onContextMenu} />,
    );
    expect(screen.container.querySelector(".agent-thread-settle")).toBeNull();
    const link = screen.container.querySelector<HTMLAnchorElement>("a.agent-thread")!;
    await act(async () => {
      link.dispatchEvent(
        new KeyboardEvent("keydown", { key: "F10", shiftKey: true, bubbles: true }),
      );
    });
    expect(onContextMenu).toHaveBeenCalledOnce();
    expect(onContextMenu).toHaveBeenCalledWith(topLevel, expect.any(Object), false);
  });
});

describe("agent card timestamp", () => {
  it("shows the live shell's timestamp while the card's arranged shell holds streaming ticks", async () => {
    const thread = {
      ...presentThreadShell(EnvironmentId.make("remote"), v2ThreadShell),
      id: ThreadId.make("chat"),
      environmentId: EnvironmentId.make("remote"),
      title: "Agent chat",
      updatedAt: "2026-09-10T00:00:00Z",
      settledAt: null,
    } satisfies EnvironmentThreadShell;
    liveTimestamp.value = "2026-09-10T00:05:00.000Z";
    try {
      await using screen = await renderCard(<ThreadCard thread={thread} onContextMenu={vi.fn()} />);
      const time = screen.container.querySelector<HTMLTimeElement>("time.agent-thread-time")!;
      expect(time.dateTime).toBe(liveTimestamp.value);
    } finally {
      liveTimestamp.value = null;
    }
  });
});

describe("agent card selection", () => {
  it("marks the open chat's card current and reveals it once as it becomes current", async () => {
    const thread = {
      ...presentThreadShell(EnvironmentId.make("remote"), v2ThreadShell),
      id: ThreadId.make("chat"),
      environmentId: EnvironmentId.make("remote"),
      title: "Agent chat",
      updatedAt: "2026-09-10T00:00:00Z",
      settledAt: null,
    } satisfies EnvironmentThreadShell;
    const reveal = vi.spyOn(HTMLElement.prototype, "scrollIntoView");
    await using screen = await renderCard(<ThreadCard thread={thread} onContextMenu={vi.fn()} />);
    const card = () => screen.container.querySelector(".agent-thread-container")!;
    expect(card().getAttribute("data-current")).toBe("false");
    expect(reveal).not.toHaveBeenCalled();
    await act(() =>
      screen.router!.navigate({
        to: "/agents/$environmentId/$threadId",
        params: { environmentId: "remote", threadId: "chat" },
      }),
    );
    expect(card().getAttribute("data-current")).toBe("true");
    expect(reveal).toHaveBeenCalledExactlyOnceWith({ block: "nearest" });
    await screen.rerender(
      <ThreadCard thread={{ ...thread, title: "Renamed" }} onContextMenu={vi.fn()} />,
    );
    expect(reveal).toHaveBeenCalledOnce();
    reveal.mockRestore();
  });
});
