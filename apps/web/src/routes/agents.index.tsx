import { createFileRoute } from "@tanstack/react-router";
import { T } from "gt-react";

export const Route = createFileRoute("/agents/")({
  component: () => (
    <div className="flex min-h-0 flex-1 items-center justify-center">
      <p className="agent-empty">
        <T>Select a thread to open its chat.</T>
      </p>
    </div>
  ),
});
