import { createFileRoute } from "@tanstack/react-router";
import { AgentsThreadView } from "../components/agents/AgentsThreadView";

export const Route = createFileRoute("/agents/$environmentId/$threadId")({
  component: () => <AgentsThreadView {...Route.useParams()} />,
});
