# Remote environments

Verify environment identity before sending credentials. Routes and repository matches are hints.
Never downgrade HTTPS or fall back to loopback. Changing the route set revokes PR routing trust.
Reordering preserves it. Keep [identity repair state](../../apps/server/src/environment/ServerEnvironment.ts)
across competing initializers.

## Peer links

- [Peer calls](../../apps/server/src/peer/PeerLinks.ts) intersect `T3-Mode-Limit` with the target's grant.
  Namespace retry keys by caller because callers share one target session.
- Below Full access, preserve [linkOrigin](../../apps/server/src/mcp/linkOrigin.ts) through forks,
  children and spawns. Only same-origin threads may be changed. No project, settings, schedule
  or link changes. Skip setup and layout commands. Refuse launches requiring a layout.
  Even Full access needs [layout approval](04_environment-auth.md#non-standard-principals).
- Agent library edits cross a link as `t3_peer_agent_profiles` port calls, never the agent tools, so
  peers merge without echoing back.
- Keep thread relay read-only. Only Full access can mint client pairing on the target.
  Enforce it there. Keep pairing human-triggered and check every delegated scope for new links.
- `linkedEnvironmentsEnabled` gates both sides (off refuses new linking/forwarding while letting
  in-flight waits and interrupts finish). Split forwarded waits into calls of at most 50 s.

## Tailnet devices

[`TailnetDevices`](../../apps/server/src/peer/TailnetDevices.ts) makes the same kind of link without
a pairing code between the members of the user's device network. A user has one network. Being one
of the owner's Tailscale nodes only gets a machine listed; it becomes a member when the owner allows
it once from any full-access member, and that act is the whole grant.

Requests arriving through Serve come from loopback with headers any local process can forge, so
nothing inbound is trusted:

- **The side giving access dials the other.** The issuer resolves the requester's address itself (a
  tailnet IP, or an https MagicDNS name, never plain http on a name), whoises it, checks its
  descriptor and stable node id against the roster, asks that address to confirm the requester's
  pending challenge, and only then mints and delivers the token. A forged request naming a real
  device's address dies at the confirmation.
- **Each direction is its own handshake.** The issuer links back before answering, so each half is
  proven by the side granting it. Gossip between members only adds addresses to try. A handshake
  slot is held for the proof only: the link back and the roster exchange run outside it, or several
  machines linking at once starve each other.
- **Membership is the grant; a link is only how it is carried.** A member links to a machine as soon
  as a sync adds it, and opening a member repairs a missing, expired, or unanswering link. A link or
  session minted while its machine was being revoked is cut by a second roster check.
- **A member is bound to its Tailscale node** (`StableID` from whois). Only the owner's Allow binds
  or rebinds it, and a different node answering for the same environment id is refused. A machine
  with no network joins whichever of the owner's nodes allowed it and takes that roster whole; a
  machine that has members takes a join only from one of them. Two networks do not merge by
  themselves. A machine refuses to join while linked environments is off, on a dev server, or when
  it revoked the allowing machine.
- **A machine announces itself.** A scan tells each machine it finds (`hello`) and that machine lists
  it after proving the address through Tailscale. Nothing is granted by a hello.

The [roster](../../apps/server/src/peer/Membership.ts) is replicated and merged last-writer-wins by
hybrid logical clock. `revoked` is a tombstone that never expires and outranks any write that does
not name it in `restores`, so a machine that missed a revocation cannot undo it. A roster write counts
only from a member session (the signed `mbr` claim, never a pairing-code link) whose machine is full
access on the receiving side, and never for an entry naming the sender. Each machine also keeps local
limits that never replicate; effective access is the narrower of roster and limit, applied to each
`/mcp` request. Agents may only narrow, and never change the machine their link comes from: widening
and restoring are the user's. A machine that leaves writes its own tombstone and clears its roster;
re-adding it is a join whose write names the tombstone in `restores`. Every member write also writes
the level an older build reads (`tailnet_device_policy`), because that build admits a machine with no
row there at full access.

Apps open members without a click: `dueNetworkMemberOpens` in
[`networkMembers.ts`](../../packages/client-runtime/src/connection/networkMembers.ts) runs a bounded
loop (two opens at once, one attempt per change, 2 s to 5 min backoff). The first open often fails
because a machine is listed the instant it is allowed. The app fetches the member's public
descriptor before asking any server to mint, and a member switched off in the app is never opened,
which is why members offer that switch and no Remove.

The server an app opens a member through asks that member for a one-time pairing credential capped
at the app's own grant, and for a network app (session subject `network-app:<id>`) at that app's
roster access. App sessions carry no agent mode ceiling, so anything below full access opens
read-only; `NETWORK_ACCESS_CEILING` in contracts sets this and caps member MCP sessions and agent
calls relayed through a connected app (`McpGatewayBroker`). Each relayed call carries the calling
chat's modes and the answering app applies them against its own reads of the target. A call moves to
the next app only when it cannot have run or is an unanswered read; a write that may have run is
never sent twice. Only a full-access chat may change the agent library, because every client syncs
it to every machine.

## Route traps

- Hosted pairing keeps the secret in the fragment and strips it from history.
- Chromium ignores PAC for loopback. Remote previews need fixed SOCKS5, renderer-issued media
  tickets per connection and no direct fallback. Tunnel loopback only, never link-local.
  Both listeners must verify the local OS user on Linux and macOS. Windows lacks that check.
- [SSH cleanup](../../packages/ssh/src/tunnel.ts) stops only servers it launched.
  Negotiate capabilities across versions. See [updates](07_server-updates.md).
