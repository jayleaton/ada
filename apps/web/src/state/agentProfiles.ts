import { useAtomValue } from "@effect/atom-react";
import {
  createAgentLibraryAtom,
  createEnvironmentAgentsAtom,
  type EnvironmentAgents,
} from "@t3tools/client-runtime/state/agentIdentity";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { AgentLibrary, McpGatewayProfile } from "@t3tools/contracts/settings";

import { environmentPresentations } from "./presentation";
import { serverEnvironment } from "./server";

const agentLibraryAtom = createAgentLibraryAtom((get) =>
  [...get(environmentPresentations.presentationsAtom).values()].flatMap(({ serverConfig }) =>
    serverConfig === null ? [] : [serverConfig.settings],
  ),
);

/** Every known environment's agents and skills, merged once for all readers. */
export function useMergedAgentLibrary(): AgentLibrary {
  return useAtomValue(agentLibraryAtom);
}

const selectProfiles = (library: AgentLibrary) => library.mcpGatewayProfiles;

/** The merged library's agents alone; skill edits do not re-render. */
export function useAgentProfiles(): ReadonlyArray<McpGatewayProfile> {
  return useAtomValue(agentLibraryAtom, selectProfiles);
}

const environmentAgentsAtom = createEnvironmentAgentsAtom((environmentId) =>
  serverEnvironment.configValueAtom(environmentId),
);

/** The agents `@` mentions can name and resolve on one environment: its own library only. */
export function useEnvironmentAgents(
  environmentId: EnvironmentId | null | undefined,
): EnvironmentAgents {
  return useAtomValue(environmentAgentsAtom(environmentId ?? null));
}
