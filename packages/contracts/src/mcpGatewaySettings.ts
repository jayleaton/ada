import * as Schema from "effect/Schema";

export const GATEWAY_SCOPE_VALUES = [
  "read",
  "create",
  "send",
  "control",
  "lifecycle",
  "approval",
  "artifact",
  "review",
  "admin",
  "delivery",
] as const;
export const GatewayScope = Schema.Literals(GATEWAY_SCOPE_VALUES);
export type GatewayScope = typeof GatewayScope.Type;

/** Agents' access when a server first hosts the gateway: read threads and manage webhooks. */
export const AGENT_GATEWAY_DEFAULT_SCOPES: ReadonlyArray<GatewayScope> = ["read", "delivery"];

/** The server-hosted gateway: whether it runs and what outside agents may do in this environment. */
export const AgentGatewaySettings = Schema.Struct({
  enabled: Schema.Boolean,
  scopes: Schema.Array(GatewayScope).check(Schema.isMaxLength(GATEWAY_SCOPE_VALUES.length)),
});
export type AgentGatewaySettings = typeof AgentGatewaySettings.Type;
