import {
  OrchestrationV2ParentSettlement,
  OrchestrationV2ParentSettlementResult,
  PEER_FOLLOW_PARENT_SETTLEMENT_TOOL,
} from "@t3tools/contracts/orchestrationV2";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import * as Schema from "effect/Schema";
import * as Struct from "effect/Struct";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";

import * as ParentSettlementFollow from "../../../orchestration-v2/ParentSettlementFollow.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import {
  McpGatewayRelayThreadTaskRequest,
  PEER_AGENT_PROFILES_TOOL,
  PEER_THREAD_TASK_TOOL,
  PeerAgentProfilesRequest,
} from "@t3tools/contracts/mcpGateway";

const PeerFollowParentSettlementTool = Tool.make(PEER_FOLLOW_PARENT_SETTLEMENT_TOOL, {
  description: "Children here follow a settlement of their parents on the calling environment.",
  parameters: Schema.Struct(
    Struct.omit(OrchestrationV2ParentSettlement.fields, ["parentEnvironmentId"]),
  ),
  success: OrchestrationV2ParentSettlementResult,
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ParentSettlementFollow.ParentSettlementFollow,
    ThreadManagementService.ThreadManagementService,
  ],
})
  .annotate(Tool.Title, "Follow a parent's settlement")
  .annotate(Tool.Strict, true)
  .annotate(Tool.Destructive, true);

const PeerThreadTaskTool = Tool.make(PEER_THREAD_TASK_TOOL, {
  description: "A task split between this environment and the calling one, by its capability.",
  parameters: McpGatewayRelayThreadTaskRequest,
  success: Schema.Unknown,
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
  ],
})
  .annotate(Tool.Title, "Relay a thread task")
  .annotate(Tool.Strict, true)
  .annotate(Tool.Destructive, true);

const PeerAgentProfilesTool = Tool.make(PEER_AGENT_PROFILES_TOOL, {
  description: "This environment's agents, read or changed by the calling environment.",
  parameters: PeerAgentProfilesRequest,
  success: Schema.Struct({ data: Schema.Unknown }),
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
  ],
})
  .annotate(Tool.Title, "Sync agents")
  .annotate(Tool.Strict, true)
  .annotate(Tool.Destructive, true);

export const PeerToolkit = Toolkit.make(
  PeerFollowParentSettlementTool,
  PeerThreadTaskTool,
  PeerAgentProfilesTool,
);
