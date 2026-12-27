import {
  type ThreadProfileSelection,
  type ThreadProfileSnapshot,
} from "@t3tools/contracts/agentProfile";
import { type AgentSkill } from "@t3tools/contracts/agentSkills";
import { OrchestrationDispatchCommandError } from "@t3tools/contracts/orchestrationDispatch";
import {
  type OrchestrationV2ProviderTurn,
  type OrchestrationV2Run,
  type OrchestrationV2RunAttempt,
} from "@t3tools/contracts/orchestrationV2";
import { type ServerProvider } from "@t3tools/contracts/server";
import { type McpGatewayProfile } from "@t3tools/contracts/settings";

import {
  type ProfileSnapshotContent,
  profileSnapshotContentHash,
} from "./ProfileSnapshotContent.ts";
import { APP_NAME } from "@t3tools/shared/branding";
import {
  matchModelLabel,
  withProfileModelOptions,
  withReasoningEffortOption,
} from "@t3tools/shared/model";

/**
 * Selects an agent's current revision for a new thread. Fields the caller set
 * explicitly stay thread overrides; everything else follows the agent.
 * Returns undefined when no agent has this id.
 */
export function agentProfileSelection(
  profiles: ReadonlyArray<McpGatewayProfile>,
  profileId: string,
  overrides: {
    readonly modelSelection?: boolean;
    readonly reasoningEffort?: boolean;
    readonly runtimeMode?: boolean;
    readonly interactionMode?: boolean;
  },
): ThreadProfileSelection | undefined {
  const profile = profiles.find((candidate) => candidate.profileId === profileId);
  if (profile === undefined) return undefined;
  return {
    profileId,
    revision: profile.revision,
    overrideFields: (
      ["modelSelection", "reasoningEffort", "runtimeMode", "interactionMode"] as const
    ).filter((field) => overrides[field] === true),
  };
}

export function labelledProviders(
  profile: Pick<McpGatewayProfile, "providerLabel">,
  providers: ReadonlyArray<ServerProvider>,
): ReadonlyArray<ServerProvider> {
  if (profile.providerLabel === undefined) return [];
  return providers.filter(
    (provider) => (provider.displayName?.trim() || provider.driver) === profile.providerLabel,
  );
}

export function profileSnapshotContent(
  profile: Pick<McpGatewayProfile, "systemPrompt" | "skillIds">,
  skills: ReadonlyArray<AgentSkill>,
): ProfileSnapshotContent {
  return {
    ...(profile.systemPrompt === undefined ? {} : { systemPrompt: profile.systemPrompt }),
    skills: skills.filter((skill) => profile.skillIds?.includes(skill.skillId)),
  };
}

export function resolveThreadCreateProfile<
  T extends {
    readonly modelSelection?: McpGatewayProfile["modelSelection"] | undefined;
    readonly runtimeMode?: McpGatewayProfile["runtimeMode"] | undefined;
    readonly interactionMode?: McpGatewayProfile["interactionMode"] | undefined;
    readonly profileSelection?:
      | {
          readonly profileId: string;
          readonly revision: number;
          readonly overrideFields: ReadonlyArray<
            "modelSelection" | "runtimeMode" | "interactionMode" | "reasoningEffort"
          >;
        }
      | undefined;
  },
>(
  command: T,
  profiles: ReadonlyArray<McpGatewayProfile>,
  providers: ReadonlyArray<ServerProvider> = [],
  skills: ReadonlyArray<AgentSkill> = [],
): T & {
  readonly profileSnapshot?: ThreadProfileSnapshot;
  readonly profileContent?: ProfileSnapshotContent;
} {
  const selection = command.profileSelection;
  if (selection === undefined) return command;
  const profile = profiles.find((candidate) => candidate.profileId === selection.profileId);
  if (profile === undefined || profile.revision !== selection.revision) {
    throw new OrchestrationDispatchCommandError({
      message: `Gateway profile '${selection.profileId}' revision ${selection.revision} is stale or missing.`,
    });
  }
  if (profile.runtimeMode === "read-only") {
    throw new OrchestrationDispatchCommandError({
      message: `Gateway profile '${selection.profileId}' is read-only and cannot create a thread.`,
    });
  }
  const overrides = new Set(selection.overrideFields);
  if (overrides.has("modelSelection") && command.modelSelection === undefined) {
    throw new OrchestrationDispatchCommandError({
      message: `Gateway profile '${selection.profileId}' requested a model override without a model selection.`,
    });
  }
  const readableMatches: ReadonlyArray<{
    readonly selection: NonNullable<McpGatewayProfile["modelSelection"]>;
    readonly effort: string | undefined;
  }> =
    profile.providerLabel === undefined || profile.modelLabel === undefined
      ? []
      : labelledProviders(profile, providers).flatMap((provider) => {
          if (provider.enabled !== true || provider.availability === "unavailable") return [];
          return matchModelLabel(provider.models, profile.modelLabel!).map(({ model, effort }) => ({
            selection: { instanceId: provider.instanceId, model: model.slug },
            effort,
          }));
        });
  if (readableMatches.length > 1) {
    throw new OrchestrationDispatchCommandError({
      message: `Gateway profile '${selection.profileId}' has an ambiguous provider/model selection (${profile.providerLabel} / ${profile.modelLabel}).`,
    });
  }
  const readableMatch = profile.modelSelection === undefined ? readableMatches[0] : undefined;
  const profileModelSelection =
    profile.modelSelection ??
    readableMatch?.selection ??
    (overrides.has("modelSelection") ||
    (profile.providerLabel === undefined && profile.modelLabel === undefined)
      ? command.modelSelection
      : undefined);
  if (profileModelSelection === undefined) {
    throw new OrchestrationDispatchCommandError({
      message: `Gateway profile '${selection.profileId}' provider/model is no longer available (${profile.providerLabel ?? "unselected"} / ${profile.modelLabel ?? "unselected"}).`,
    });
  }
  const baseModelSelection =
    overrides.has("modelSelection") && command.modelSelection !== undefined
      ? command.modelSelection
      : profileModelSelection;
  const reasoningEffort = profile.reasoningEffort ?? readableMatch?.effort;
  const descriptors = providers
    .find((provider) => provider.instanceId === baseModelSelection.instanceId)
    ?.models.find((model) => model.slug === baseModelSelection.model)
    ?.capabilities?.optionDescriptors;
  // Explicit launch options replace the agent's saved options and thinking level together.
  const profileOptions = withProfileModelOptions(
    baseModelSelection.options,
    profile.modelOptions,
    descriptors,
  );
  const options =
    reasoningEffort === undefined
      ? profileOptions
      : withReasoningEffortOption(profileOptions, reasoningEffort, descriptors);
  const modelSelection =
    overrides.has("reasoningEffort") || options === baseModelSelection.options
      ? baseModelSelection
      : { ...baseModelSelection, options };
  const runtimeMode = overrides.has("runtimeMode") ? command.runtimeMode : profile.runtimeMode;
  const interactionMode = overrides.has("interactionMode")
    ? command.interactionMode
    : profile.interactionMode;
  if (runtimeMode === undefined || interactionMode === undefined) {
    throw new OrchestrationDispatchCommandError({
      message: `Gateway profile '${selection.profileId}' declared an override without an explicit value.`,
    });
  }
  const source = (
    field: "modelSelection" | "runtimeMode" | "interactionMode" | "reasoningEffort",
  ) => (overrides.has(field) ? ("thread-override" as const) : ("profile" as const));
  const profileContent = profileSnapshotContent(profile, skills);
  return {
    ...command,
    modelSelection,
    runtimeMode,
    interactionMode,
    profileContent,
    profileSnapshot: {
      profileId: profile.profileId,
      profileName: profile.name,
      revision: profile.revision,
      contentHash: profileSnapshotContentHash(profileContent),
      ...(reasoningEffort === undefined ? {} : { reasoningEffort }),
      ...(profile.includeUserSkills === false ? { includeUserSkills: false } : {}),
      effectiveSource: {
        modelSelection: source("modelSelection"),
        runtimeMode: source("runtimeMode"),
        interactionMode: source("interactionMode"),
        reasoningEffort: source("reasoningEffort"),
      },
    },
  };
}

/** Per-thread instructions follow the thread through provider switches and live profile edits. */
export function agentProfilePrompt(
  text: string,
  systemPrompt: string | undefined,
  options?: { readonly updated?: boolean; readonly cleared?: boolean },
): string {
  const instructions = systemPrompt?.trim();
  if (instructions) {
    const body =
      options?.updated === true
        ? `Updated instructions: these supersede any earlier agent_profile_instructions in this conversation.\n\n${instructions}`
        : instructions;
    return `<agent_profile_instructions>\n${body}\n</agent_profile_instructions>\n\n${text}`;
  }
  if (options?.cleared === true) {
    return `<agent_profile_instructions>\nAgent instructions have been cleared; earlier agent_profile_instructions in this conversation no longer apply.\n</agent_profile_instructions>\n\n${text}`;
  }
  return text;
}

/**
 * Turns that skip the full instructions still name them: hundreds of thousands of tokens later,
 * a model stops honoring per-turn duties it can no longer see. Built from the thread's current
 * resolved profile content, so the bytes stay identical turn to turn while unchanged and keep the
 * provider's prompt cache warm.
 */
export function agentProfileReminder(
  text: string,
  profileName: string | null | undefined,
  content: ProfileSnapshotContent,
): string {
  if (!content.systemPrompt?.trim() && content.skills.length === 0) return text;
  const skillNames = content.skills.map((skill) => skill.name);
  const agent = profileName ? `the ${APP_NAME} agent "${profileName}"` : `an ${APP_NAME} agent`;
  const skills = skillNames.length === 0 ? "" : ` and assigned skills (${skillNames.join(", ")})`;
  return `<agent_profile_reminder>You are running as ${agent}. Your latest agent_profile_instructions${skills} in this conversation still apply; re-read a skill's SKILL.md when its trigger applies.</agent_profile_reminder>\n\n${text}`;
}

export interface AgentProfileDeliveryCheck {
  readonly state: "current" | "initial" | "updated";
  /** Latest uncompacted hash accepted in this native conversation when `state === "updated"`. */
  readonly previousContentHash?: string;
}

/** An accepted prompt remains in the same native conversation until compaction or rollback.
 * Adapters replace the native id when resume fails; resend changed content as authoritative. */
export function agentProfileDeliveryState(input: {
  readonly profileContentHash: string;
  readonly nativeThreadId: string | undefined;
  readonly run: Pick<OrchestrationV2Run, "providerThreadId">;
  readonly runs: ReadonlyArray<
    Pick<OrchestrationV2Run, "id" | "ordinal" | "status" | "providerThreadId">
  >;
  readonly attempts: ReadonlyArray<
    Pick<
      OrchestrationV2RunAttempt,
      | "id"
      | "runId"
      | "attemptOrdinal"
      | "providerThreadId"
      | "nativeThreadId"
      | "profileContentHash"
    >
  >;
  readonly providerTurns: ReadonlyArray<
    Pick<OrchestrationV2ProviderTurn, "runAttemptId" | "status">
  >;
  /** Manual `/compact` runs and runs whose provider reported a compaction. */
  readonly compactedRunIds: ReadonlySet<string>;
}): AgentProfileDeliveryCheck {
  if (input.nativeThreadId === undefined) return { state: "initial" };
  const accepted = new Set(
    input.providerTurns
      .filter((turn) => turn.status === "completed" || turn.status === "interrupted")
      .map((turn) => turn.runAttemptId),
  );
  const ordinals = new Map(
    input.runs
      .filter(
        (run) =>
          run.providerThreadId === input.run.providerThreadId && run.status !== "rolled_back",
      )
      .map((run) => [run.id, run.ordinal]),
  );
  const latest = input.attempts
    .filter(
      (attempt) =>
        attempt.profileContentHash !== undefined &&
        attempt.providerThreadId === input.run.providerThreadId &&
        attempt.nativeThreadId === input.nativeThreadId &&
        accepted.has(attempt.id) &&
        ordinals.has(attempt.runId),
    )
    .map((attempt) => ({ attempt, ordinal: ordinals.get(attempt.runId)! }))
    .toSorted(
      (a, b) => a.ordinal - b.ordinal || a.attempt.attemptOrdinal - b.attempt.attemptOrdinal,
    )
    .at(-1);
  if (latest === undefined) return { state: "initial" };
  // A compaction in the delivering run itself may already have summarized the instructions away.
  const compacted = [...ordinals].some(
    ([runId, ordinal]) => ordinal >= latest.ordinal && input.compactedRunIds.has(runId),
  );
  if (compacted) return { state: "initial" };
  if (latest.attempt.profileContentHash === input.profileContentHash) {
    return { state: "current" };
  }
  return { state: "updated", previousContentHash: latest.attempt.profileContentHash! };
}

/** Latest accepted profile content hash on any non-rolled-back run of this thread. */
export function latestAcceptedProfileContentHash(input: {
  readonly runs: ReadonlyArray<Pick<OrchestrationV2Run, "id" | "ordinal" | "status">>;
  readonly attempts: ReadonlyArray<
    Pick<OrchestrationV2RunAttempt, "id" | "runId" | "attemptOrdinal" | "profileContentHash">
  >;
  readonly providerTurns: ReadonlyArray<
    Pick<OrchestrationV2ProviderTurn, "runAttemptId" | "status">
  >;
}): string | undefined {
  const accepted = new Set(
    input.providerTurns
      .filter((turn) => turn.status === "completed" || turn.status === "interrupted")
      .map((turn) => turn.runAttemptId),
  );
  const ordinals = new Map(
    input.runs.filter((run) => run.status !== "rolled_back").map((run) => [run.id, run.ordinal]),
  );
  return input.attempts
    .filter(
      (attempt) =>
        attempt.profileContentHash !== undefined &&
        accepted.has(attempt.id) &&
        ordinals.has(attempt.runId),
    )
    .map((attempt) => ({ attempt, ordinal: ordinals.get(attempt.runId)! }))
    .toSorted(
      (a, b) => a.ordinal - b.ordinal || a.attempt.attemptOrdinal - b.attempt.attemptOrdinal,
    )
    .at(-1)?.attempt.profileContentHash;
}
