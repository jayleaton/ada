import { APP_NAME } from "@t3tools/shared/branding";
import { addPresetSkills, type AgentPreset } from "@t3tools/shared/agentPresets";
import type { McpGatewayProfile } from "@t3tools/contracts/settings";
import { Link, useNavigate } from "@tanstack/react-router";
import { CalendarClockIcon, PlusIcon, UsersRoundIcon } from "lucide-react";
import { useState, type ReactElement } from "react";
import { useAgentLibrary } from "../../hooks/useAgentLibrary";
import { useClientSettings } from "../../hooks/useSettings";
import { randomUUID } from "../../lib/utils";
import { useEnvironmentProviders, useEnvironments } from "../../state/environments";
import { useScheduledTasks, useScheduledTasksSupported } from "../../state/scheduledTasks";
import { Dialog, DialogDescription, DialogPopup, DialogTitle } from "../ui/dialog";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { AgentEditor } from "./AgentEditor";
import { AgentPresetPicker } from "./AgentPresetPicker";
import { AgentRailTile, AgentRailTileBody, agentRailTileClass } from "./AgentRailTile";
import { visibleAgentProviders } from "./agentModelCatalog";
import { agentColorFor } from "./agents.logic";
import { useAgentOrder } from "./useAgentOrder";

type AgentEditorState =
  | { readonly step: "start"; readonly presets: ReadonlyArray<AgentPreset> | null }
  | {
      readonly step: "new";
      readonly preset: AgentPreset | null;
      readonly presets: ReadonlyArray<AgentPreset> | null;
    }
  | { readonly step: "edit"; readonly profile: McpGatewayProfile };

/** The rail's short labels ("New", "All", "Scheduled") spell out in full on hover. */
function RailTooltip({ label, children }: { label: string; children: ReactElement }) {
  return (
    <Tooltip>
      <TooltipTrigger render={children} />
      <TooltipPopup side="right">{label}</TooltipPopup>
    </Tooltip>
  );
}

/** Creates and edits agents. Reads live provider statuses, so it subscribes only while open. */
function AgentEditorDialog({
  editor,
  onChange: setEditor,
}: {
  editor: AgentEditorState;
  onChange: (editor: AgentEditorState | null) => void;
}) {
  const { profiles, skills, skillsAvailable, skillResourcesAvailable, updateSettings } =
    useAgentLibrary();
  const { environments } = useEnvironments();
  const providersByEnvironment = useEnvironmentProviders();
  const modelPreferences = useClientSettings((settings) => settings.providerModelPreferences);
  const online = environments.filter((env) => env.connection.phase === "connected");
  if (editor.step === "start") {
    return (
      <AgentPresetPicker
        loadedPresets={editor.presets}
        onScratch={() => setEditor({ step: "new", preset: null, presets: editor.presets })}
        onPick={(preset, presets) => setEditor({ step: "new", preset, presets })}
        onClose={() => setEditor(null)}
      />
    );
  }
  return (
    <AgentEditor
      key={editor.step === "new" ? (editor.preset?.id ?? "scratch") : editor.profile.profileId}
      profile={editor.step === "edit" ? editor.profile : null}
      preset={editor.step === "new" ? editor.preset : null}
      skillsAvailable={skillsAvailable}
      profiles={profiles}
      skills={skills}
      providers={online.flatMap((env) =>
        env.serverConfig
          ? visibleAgentProviders(
              env.environmentId,
              providersByEnvironment.get(env.environmentId) ?? [],
              {
                providerModelPreferences: modelPreferences,
              },
            )
          : [],
      )}
      machines={environments}
      {...(editor.step === "new" && {
        onBack: () => setEditor({ step: "start", presets: editor.preset ? editor.presets : null }),
      })}
      onClose={() => setEditor(null)}
      onSave={(profile, presetSkills) => {
        if (editor.step === "edit")
          return updateSettings({
            mcpGatewayProfiles: profiles.map((item) =>
              item.profileId === profile.profileId ? profile : item,
            ),
          });
        if (presetSkills.length === 0)
          return updateSettings({ mcpGatewayProfiles: [...profiles, profile] });
        if (presetSkills.some((skill) => skill.resources.length) && !skillResourcesAvailable)
          throw new Error(`Update ${APP_NAME} on this machine to add this preset’s skill files.`);
        const added = addPresetSkills(skills, presetSkills, {
          now: profile.createdAt,
          makeId: randomUUID,
        });
        return updateSettings({
          agentSkills: added.agentSkills,
          mcpGatewayProfiles: [
            ...profiles,
            {
              ...profile,
              skillIds: [...new Set([...(profile.skillIds ?? []), ...added.skillIds])],
            },
          ],
        });
      }}
    />
  );
}

function DeleteAgentDialog({
  profile: deleting,
  onClose,
}: {
  profile: McpGatewayProfile;
  onClose: () => void;
}) {
  const { profiles, updateSettings } = useAgentLibrary();
  const [busy, setBusy] = useState(false);
  const [deleteError, setDeleteError] = useState("");
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
    >
      <DialogPopup>
        <div className="agent-dialog p-6">
          <DialogTitle>Delete {deleting.name}?</DialogTitle>
          <DialogDescription className="mt-2">
            Existing threads will remain visible in All. This does not stop running work.
          </DialogDescription>
          {deleteError && <p role="alert">{deleteError}</p>}
          <div className="agent-form">
            <footer>
              <button disabled={busy} onClick={() => onClose()}>
                Cancel
              </button>
              <button
                className="agent-primary"
                disabled={busy}
                onClick={async () => {
                  setBusy(true);
                  try {
                    const deleted = await updateSettings({
                      mcpGatewayProfiles: profiles.filter(
                        (p) => p.profileId !== deleting.profileId,
                      ),
                    });
                    if (deleted) onClose();
                    else setDeleteError("Could not delete the agent. Try again.");
                  } catch (cause) {
                    setDeleteError(
                      cause instanceof Error ? cause.message : "Could not delete the agent.",
                    );
                  }
                  setBusy(false);
                }}
              >
                {busy ? "Deleting…" : "Delete agent"}
              </button>
            </footer>
          </div>
        </div>
      </DialogPopup>
    </Dialog>
  );
}

/** Owns the agent editor and delete dialogs, so opening one never renders the chat list. */
export function AgentsRail({
  filter,
  onFilterChange,
  activeTotal,
  activeByProfile,
}: {
  filter: string | null;
  onFilterChange: (profileId: string | null) => void;
  /** Unsettled chats across every agent, and for each one. */
  activeTotal: number;
  activeByProfile: ReadonlyMap<string, number>;
}) {
  const { profiles, available } = useAgentLibrary();
  const { orderedProfiles, swapAgents } = useAgentOrder(profiles);
  const { environments } = useEnvironments();
  const machineLabels = new Map(environments.map((env) => [env.environmentId, env.label]));
  const navigate = useNavigate();
  const scheduledSupported = useScheduledTasksSupported();
  const scheduledTasks = useScheduledTasks();
  const [editor, setEditor] = useState<AgentEditorState | null>(null);
  const [deleting, setDeleting] = useState<McpGatewayProfile | null>(null);
  return (
    <>
      <aside className="agents-filters" aria-label="Agents">
        <RailTooltip label="New agent">
          <button
            type="button"
            className={agentRailTileClass}
            aria-label="New agent"
            disabled={!available}
            onClick={() => setEditor({ step: "start", presets: null })}
          >
            <AgentRailTileBody
              icon={
                <span className="flex size-7 items-center justify-center rounded-full bg-primary text-primary-foreground">
                  <PlusIcon className="size-4" />
                </span>
              }
              label="New"
              count={0}
            />
          </button>
        </RailTooltip>
        <nav className="agents-rail-list" aria-label="Agent filters">
          <RailTooltip label="All agents">
            <button
              type="button"
              className={agentRailTileClass}
              aria-current={filter === null ? "true" : undefined}
              aria-label={`All agents, ${activeTotal} active`}
              onClick={() => onFilterChange(null)}
            >
              <AgentRailTileBody
                icon={<UsersRoundIcon className="size-5 text-muted-foreground" />}
                label="All"
                count={activeTotal}
              />
            </button>
          </RailTooltip>
          {orderedProfiles.map((profile, index) => {
            const previous = orderedProfiles[index - 1]?.profileId;
            const next = orderedProfiles[index + 1]?.profileId;
            return (
              <AgentRailTile
                key={profile.profileId}
                profile={profile}
                color={agentColorFor(profile, profiles)}
                activeCount={activeByProfile.get(profile.profileId) ?? 0}
                selected={filter === profile.profileId}
                machineLabels={machineLabels}
                onSelect={() => onFilterChange(profile.profileId)}
                actions={{
                  editDisabled: !available,
                  scheduleDisabled: scheduledSupported
                    ? !available || profile.runtimeMode === "read-only"
                    : null,
                  moveUpDisabled: previous === undefined,
                  moveDownDisabled: next === undefined,
                  onEdit: () => setEditor({ step: "edit", profile }),
                  onSchedule: () =>
                    navigate({
                      to: "/agents/scheduled",
                      search: { agent: profile.profileId },
                    }),
                  onMoveUp: () => swapAgents(profile.profileId, previous),
                  onMoveDown: () => swapAgents(profile.profileId, next),
                  onDelete: () => setDeleting(profile),
                }}
              />
            );
          })}
        </nav>
        {scheduledSupported && (
          <RailTooltip label="Scheduled tasks">
            <Link
              to="/agents/scheduled"
              className={agentRailTileClass}
              aria-label="Scheduled tasks"
              activeProps={{ "aria-current": "page" }}
            >
              <AgentRailTileBody
                icon={<CalendarClockIcon className="size-5 text-muted-foreground" />}
                label="Scheduled"
                count={scheduledTasks.filter(({ task }) => task.enabled).length}
              />
            </Link>
          </RailTooltip>
        )}
      </aside>
      {editor && <AgentEditorDialog editor={editor} onChange={setEditor} />}
      {deleting && <DeleteAgentDialog profile={deleting} onClose={() => setDeleting(null)} />}
    </>
  );
}
