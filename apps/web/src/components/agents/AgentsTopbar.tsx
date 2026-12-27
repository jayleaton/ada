import { APP_NAME } from "@t3tools/shared/branding";
import {
  markAgentTemplateMerged,
  type AgentTemplateUpdate,
} from "@t3tools/shared/agentTemplateUpdates";
import { Link, type LinkProps } from "@tanstack/react-router";
import { ChartNoAxesColumnIcon, PlusIcon, SearchIcon, SettingsIcon, XIcon } from "lucide-react";
import { useState, type ReactNode } from "react";
import { openCommandPalette } from "../../commandPaletteBus";
import { useAgentLibrary } from "../../hooks/useAgentLibrary";
import { useEnvironments } from "../../state/environments";
import { BrandMark } from "../BrandMark";
import { PullRequestGlyph } from "../pullRequest/pullRequestIcons";
import { readPullRequestListPreferences } from "../pullRequest/pullRequestListPreferences";
import { UpdateButton } from "../sidebar/SidebarUpdatePill";
import { useToggleWorkspaceView } from "../sidebar/mainAppLocation";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { AgentGatewayStatus } from "./AgentGatewayStatus";
import { AgentSkillsEditor } from "./AgentSkillsEditor";
import { AgentTaskDialog, type AgentTaskSeed } from "./AgentTaskDialog";
import { AgentTemplateUpdates } from "./AgentTemplateUpdates";
import { ServerAgentGatewayStatus } from "./ServerAgentGatewayStatus";
import { useAgentOrder } from "./useAgentOrder";
import { useAgentTemplateUpdates } from "./useAgentTemplateUpdates";

function TopbarIconLink({
  label,
  children,
  ...link
}: Pick<LinkProps, "to" | "search"> & { label: string; children: ReactNode }) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Link {...link} aria-label={label} className="agent-icon-button">
            {children}
          </Link>
        }
      />
      <TooltipPopup side="bottom">{label}</TooltipPopup>
    </Tooltip>
  );
}

/** Owns the Skills and Updates dialogs, so opening one never renders the chat list. */
export function AgentsTopbar({
  query,
  onQueryChange,
}: {
  query: string;
  onQueryChange: (query: string) => void;
}) {
  const { profiles, skills, skillsAvailable, updateSettings } = useAgentLibrary();
  const { orderedProfiles } = useAgentOrder(profiles);
  const templateUpdates = useAgentTemplateUpdates();
  const { environments } = useEnvironments();
  const toggleWorkspaceView = useToggleWorkspaceView();
  const [skillsOpen, setSkillsOpen] = useState(false);
  const [updatesOpen, setUpdatesOpen] = useState(false);
  const [merging, setMerging] = useState<{
    readonly update: AgentTemplateUpdate;
    readonly seed: AgentTaskSeed;
  } | null>(null);
  const library = { agentSkills: skills, mcpGatewayProfiles: profiles };
  // The page reads every connected server, so one offering pull requests is enough.
  const pullRequestsSupported = environments.some(
    (environment) => environment.serverConfig?.environment.capabilities.pullRequests === true,
  );
  return (
    <>
      <header className="agents-topbar">
        <Link to="/" className="agents-brand">
          <BrandMark className="size-4" />
          <strong>{APP_NAME}</strong>
        </Link>
        <nav aria-label="Workspace view">
          <span aria-current="page">Agents</span>
          <Link
            to="/"
            onClick={(event) => {
              if (event.metaKey || event.ctrlKey || event.shiftKey) return;
              // Return to the chat left open in the threads view, not a fresh draft.
              event.preventDefault();
              void toggleWorkspaceView("threads");
            }}
          >
            Threads
          </Link>
        </nav>
        <div className="agents-search">
          <SearchIcon size={15} aria-hidden="true" />
          <input
            type="text"
            role="searchbox"
            aria-label="Search all chats"
            placeholder="Search all chats…"
            value={query}
            onChange={(event) => onQueryChange(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Escape") onQueryChange("");
            }}
          />
          {query && (
            <button aria-label="Clear chat search" onClick={() => onQueryChange("")}>
              <XIcon size={14} />
            </button>
          )}
        </div>
        {window.desktopBridge?.getMcpGatewayLaunchConfig?.() ? (
          <AgentGatewayStatus />
        ) : (
          <ServerAgentGatewayStatus />
        )}
        <div className="agents-topbar-actions">
          <div className="agents-topbar-group">
            <button
              className="agent-icon-button"
              disabled={!skillsAvailable}
              onClick={() => setSkillsOpen(true)}
            >
              Skills
            </button>
            {templateUpdates.length > 0 && (
              <button
                className="agent-icon-button"
                aria-haspopup="dialog"
                onClick={() => setUpdatesOpen(true)}
              >
                Updates · {templateUpdates.length}
              </button>
            )}
            <button
              className="agent-icon-button"
              onClick={() => openCommandPalette({ open: "add-project" })}
            >
              <PlusIcon size={14} /> Add project
            </button>
          </div>
          <div className="agents-topbar-group agents-topbar-icons">
            <UpdateButton className="agent-icon-button agent-update-button" />
            {pullRequestsSupported && (
              <TopbarIconLink
                label="Pull Requests"
                to="/pull-requests"
                search={readPullRequestListPreferences()}
              >
                <PullRequestGlyph.pullRequest className="size-[15px]" />
              </TopbarIconLink>
            )}
            <TopbarIconLink label="Usage" to="/usage">
              <ChartNoAxesColumnIcon size={15} />
            </TopbarIconLink>
            <TopbarIconLink label="Settings" to="/settings">
              <SettingsIcon size={15} />
            </TopbarIconLink>
          </div>
        </div>
      </header>
      {skillsOpen && (
        <AgentSkillsEditor
          skills={skills}
          onClose={() => setSkillsOpen(false)}
          onSave={(agentSkills) => updateSettings({ agentSkills })}
        />
      )}
      {updatesOpen && (
        <AgentTemplateUpdates
          updates={templateUpdates}
          onMerge={(update, seed) => {
            setUpdatesOpen(false);
            setMerging({ update, seed });
          }}
          onClose={() => setUpdatesOpen(false)}
        />
      )}
      {merging && (
        <AgentTaskDialog
          profiles={profiles}
          orderedProfiles={orderedProfiles}
          seed={merging.seed}
          onSeedStarted={() =>
            void updateSettings(
              markAgentTemplateMerged(library, merging.update, new Date().toISOString()),
            )
          }
          onClose={() => setMerging(null)}
        />
      )}
    </>
  );
}
