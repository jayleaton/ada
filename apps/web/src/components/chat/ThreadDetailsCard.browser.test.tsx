import { StrictMode } from "react";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { act, render } from "../../../test/render";
import { useRightPanelStore } from "../../rightPanelStore";
import { PopoverCreateHandle } from "../ui/popover";
import { ChatCanvasContext } from "./ChatCanvasContext";
import { resolveChatCanvasLayout } from "./chatCanvasLayout";
import { ThreadDetailsCard } from "./ThreadDetailsCard";
import { ThreadDetailsSection, useThreadDetailsSectionCollapsed } from "./ThreadDetailsSection";

vi.mock(import("~/state/query"), async (original) => ({
  ...(await original()),
  useEnvironmentQuery: () => ({ data: null, error: null }) as never,
}));
const threadB: ScopedThreadRef = {
  environmentId: EnvironmentId.make("environment"),
  threadId: ThreadId.make("thread-b"),
};
const container = { width: 1200, height: 800 };
const placement = { x: 908, y: 0, right: 12, width: 280, height: 400 } as const;

function setup() {
  useRightPanelStore.setState({ threadPanelVisibilityByThreadKey: {} });
  const anchor = document.createElement("div");
  document.body.append(anchor);
  return {
    anchor: { current: anchor },
    handle: PopoverCreateHandle(),
    [Symbol.dispose]: () => anchor.remove(),
  };
}

function Card({
  threadRef,
  inline,
  fixture,
  rows = 1,
  automationRows = 0,
  serverOverflowRows = 0,
  issueListRows = 0,
}: {
  threadRef: ScopedThreadRef;
  inline: boolean;
  fixture: ReturnType<typeof setup>;
  /** Rows of 100px shown at full density. Compact always takes 50px. */
  rows?: number;
  /** Rows of 100px in an automations list shown at full density. */
  automationRows?: number;
  /** Rows of 100px that expanded server lists add, which density ignores. */
  serverOverflowRows?: number;
  /** Rows of 100px that expanded linked issues add, which density ignores. */
  issueListRows?: number;
}) {
  return (
    // The web root renders in StrictMode, which re-runs ref callbacks on every mount.
    <StrictMode>
      <ChatCanvasContext
        value={{
          container,
          lane: { padding: 48, minChatWidth: 640 },
          layout: resolveChatCanvasLayout({ container, preview: null }),
          previewKey: null,
          measureDetailsCard: () => {},
          resizeDetailsCard: () => {},
          detailsCardTopInset: 0,
          preferredDetailsCard: placement,
          detailsCardPlacement: inline ? placement : null,
        }}
      >
        <ThreadDetailsCard
          threadRef={threadRef}
          anchor={fixture.anchor}
          handle={fixture.handle}
          contentKey={String(rows)}
        >
          {(density) => (
            <>
              <p style={{ height: density === "full" ? rows * 100 : 50 }}>
                Details for {threadRef.threadId}
              </p>
              <button type="button" aria-roledescription="sortable" aria-pressed="false">
                Grip
              </button>
              {density === "full" && automationRows > 0 ? (
                <section data-thread-automations-panel style={{ height: automationRows * 100 }} />
              ) : null}
              {density === "full" && serverOverflowRows > 0 ? (
                <div
                  data-thread-details-server-overflow
                  style={{ height: serverOverflowRows * 100 }}
                />
              ) : null}
              {issueListRows > 0 ? (
                <div data-thread-details-issue-list style={{ height: issueListRows * 100 }} />
              ) : null}
            </>
          )}
        </ThreadDetailsCard>
      </ChatCanvasContext>
    </StrictMode>
  );
}

it("reopens after a normal close", async () => {
  using fixture = setup();
  await using _screen = await render(<Card threadRef={threadB} inline={false} fixture={fixture} />);
  const setOpen = (open: boolean) =>
    act(() => useRightPanelStore.getState().setThreadPanelOpen(threadB, "popover", open));
  await setOpen(true);
  await expect.element(page.getByText("Details for thread-b")).toBeVisible();
  await setOpen(false);
  await expect.element(page.getByText("Details for thread-b")).not.toBeInTheDocument();
  await setOpen(true);
  await expect.element(page.getByText("Details for thread-b")).toBeVisible();
});

it("defaults children section to collapsed while preserving stored expanded preference and lineage default", async () => {
  localStorage.removeItem("t3code:thread-details:children-collapsed");
  localStorage.removeItem("t3code:thread-details:lineage-collapsed");

  function Probe() {
    const [childrenCollapsed, setChildrenCollapsed] = useThreadDetailsSectionCollapsed("children");
    const [lineageCollapsed, setLineageCollapsed] = useThreadDetailsSectionCollapsed("lineage");
    return (
      <>
        <ThreadDetailsSection
          headingId="children-heading"
          title="Children (2)"
          collapsed={childrenCollapsed}
          onCollapsedChange={setChildrenCollapsed}
          chevronPosition="start"
        >
          <span>Child list content</span>
        </ThreadDetailsSection>
        <ThreadDetailsSection
          headingId="lineage-heading"
          title="Lineage"
          collapsed={lineageCollapsed}
          onCollapsedChange={setLineageCollapsed}
        >
          <span>Lineage content</span>
        </ThreadDetailsSection>
      </>
    );
  }

  await using first = await render(<Probe />, { router: false });
  const childrenToggle = page.getByRole("button", { name: "Children (2)" });
  const lineageToggle = page.getByRole("button", { name: "Lineage" });
  await expect.element(childrenToggle).toHaveAttribute("aria-expanded", "false");
  await expect.element(page.getByText("Child list content")).not.toBeInTheDocument();
  await expect.element(lineageToggle).toHaveAttribute("aria-expanded", "true");
  await expect.element(page.getByText("Lineage content")).toBeVisible();

  await childrenToggle.click();
  await expect.element(childrenToggle).toHaveAttribute("aria-expanded", "true");
  await expect.element(page.getByText("Child list content")).toBeVisible();
  await first.unmount();

  // Stored `false` (expanded) is preserved on subsequent mounts.
  await using _second = await render(<Probe />, { router: false });
  await expect
    .element(page.getByRole("button", { name: "Children (2)" }))
    .toHaveAttribute("aria-expanded", "true");
  localStorage.removeItem("t3code:thread-details:children-collapsed");
});
