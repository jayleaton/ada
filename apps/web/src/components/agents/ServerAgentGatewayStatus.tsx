import { agentGatewayStatusLabel } from "@t3tools/client-runtime/gateway";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";

import { usePrimaryEnvironment } from "../../state/environments";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { useServerAgentGatewayStatus } from "../settings/ServerAgentGatewaySettings";

/** Outside the desktop app, the gateway this environment's server hosts for itself. */
export function ServerAgentGatewayStatus() {
  const environment = usePrimaryEnvironment();
  const supported =
    environment !== null &&
    environment.connection.phase === "connected" &&
    environment.serverConfig?.environment.capabilities.agentGateway === true;
  return supported ? (
    <ServerAgentGatewayLabel environmentId={environment.environmentId} />
  ) : (
    <GatewayLabel label="Desktop only" connected={false} />
  );
}

function ServerAgentGatewayLabel({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const status = useServerAgentGatewayStatus(environmentId);
  return (
    <GatewayLabel
      label={status === null ? "Loading…" : agentGatewayStatusLabel(status)}
      connected={status?.host === "server" && status.enabled && status.state === "running"}
    />
  );
}

function GatewayLabel({
  label,
  connected,
}: {
  readonly label: string;
  readonly connected: boolean;
}) {
  return (
    <div className="agent-gateway" data-connected={connected}>
      <AgentGatewayIndicator label={label} connected={connected} />
    </div>
  );
}

/** A healthy gateway shrinks to its dot so the topbar keeps its window drag space. */
export function AgentGatewayIndicator({
  label,
  connected,
  description,
}: {
  readonly label: string;
  readonly connected: boolean;
  readonly description?: string;
}) {
  const status = (
    <span role="status" aria-live="polite" aria-description={description}>
      <span className="agent-gateway-dot" aria-hidden="true" />
      <span className={connected ? "sr-only" : undefined}>
        Agent gateway <span className="text-muted-foreground">{label}</span>
      </span>
    </span>
  );
  if (!connected) return status;
  return (
    <Tooltip>
      <TooltipTrigger render={status} />
      <TooltipPopup side="bottom">Agent gateway {label.toLowerCase()}</TooltipPopup>
    </Tooltip>
  );
}
