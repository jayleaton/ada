import { createFileRoute } from "@tanstack/react-router";
import { T } from "gt-react";
import { AgentsOverviewPanel } from "../components/agents/AgentsOverviewPanel";

export const Route = createFileRoute("/agents/")({
  component: () => (
    <div className="flex min-h-0 flex-1 overflow-hidden">
      <div className="flex min-w-0 flex-1 items-center justify-center">
        <p className="agent-empty">
          <T>Select a thread to open its chat.</T>
        </p>
      </div>
      <aside className="hidden w-[var(--thread-details-panel-width,280px)] shrink-0 flex-col p-3 lg:flex">
        <AgentsOverviewPanel />
      </aside>
    </div>
  ),
});
