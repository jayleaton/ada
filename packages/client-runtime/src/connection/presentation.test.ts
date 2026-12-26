import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "@effect/vitest";
import * as Option from "effect/Option";

import {
  BearerConnectionProfile,
  type ConnectionCatalogEntry,
  type ConnectionRoute,
} from "./catalog.ts";
import {
  BearerConnectionTarget,
  ConnectionBlockedError,
  ConnectionTransientError,
  PrimaryConnectionTarget,
  type SupervisorConnectionState,
} from "./model.ts";
import {
  connectionStatusText,
  environmentMcpUrl,
  localEnvironmentMcpUrl,
  presentConnectionState,
} from "./presentation.ts";

const TARGET = new BearerConnectionTarget({
  environmentId: EnvironmentId.make("environment-1"),
  label: "Remote environment",
  connectionId: "connection-1",
});

const ENTRY: ConnectionCatalogEntry = {
  target: TARGET,
  profile: Option.some(
    new BearerConnectionProfile({
      connectionId: TARGET.connectionId,
      environmentId: TARGET.environmentId,
      label: TARGET.label,
      httpBaseUrl: "https://environment.example.test",
      wsBaseUrl: "wss://environment.example.test",
    }),
  ),
  enabled: true,
};

function supervisorState(overrides: Partial<SupervisorConnectionState>): SupervisorConnectionState {
  return {
    desired: true,
    network: "online",
    phase: "connecting",
    stage: "preparing",
    attempt: 1,
    generation: 0,
    lastFailure: null,
    retryAt: null,
    refusedRouteIds: [],
    ...overrides,
  };
}

describe("connection presentation", () => {
  it("copies the MCP address of the route this device is connected over first", () => {
    const route = (connectionId: string, httpBaseUrl: string): ConnectionRoute => {
      const target = new BearerConnectionTarget({ ...TARGET, connectionId });
      return {
        target,
        profile: Option.some(
          new BearerConnectionProfile({
            connectionId,
            environmentId: TARGET.environmentId,
            label: TARGET.label,
            httpBaseUrl,
            wsBaseUrl: httpBaseUrl.replace(/^http/, "ws"),
          }),
        ),
      };
    };
    const lan = route("lan", "http://192.168.4.53:3773/");
    const tailnet = route("tailnet", "http://100.115.1.44:3773/");
    const serve = route("serve", "https://machine.tailnet.ts.net/");
    const entry: ConnectionCatalogEntry = {
      ...ENTRY,
      target: lan.target,
      profile: lan.profile,
      alternateRoutes: [tailnet, serve],
    };

    expect(environmentMcpUrl({ entry, connectedTarget: tailnet.target })).toBe(
      "http://100.115.1.44:3773/mcp",
    );
    expect(environmentMcpUrl({ entry })).toBe("http://192.168.4.53:3773/mcp");
  });

  it("offers loopback and https, but never a plain-http LAN address", () => {
    const primary = new PrimaryConnectionTarget({
      environmentId: TARGET.environmentId,
      label: "This machine",
      httpBaseUrl: "http://127.0.0.1:3773",
      wsBaseUrl: "ws://127.0.0.1:3773",
    });
    const entry: ConnectionCatalogEntry = {
      ...ENTRY,
      target: primary,
      profile: Option.none(),
    };

    expect(localEnvironmentMcpUrl({ entry })).toBe("http://127.0.0.1:3773/mcp");

    const lan: ConnectionCatalogEntry = {
      ...entry,
      target: new PrimaryConnectionTarget({
        environmentId: TARGET.environmentId,
        label: "This machine",
        httpBaseUrl: "http://192.168.4.53:3773",
        wsBaseUrl: "ws://192.168.4.53:3773",
      }),
    };
    expect(localEnvironmentMcpUrl({ entry: lan })).toBeNull();
  });

  it("distinguishes initial connection, reconnect, and retry errors", () => {
    expect(presentConnectionState(supervisorState({ phase: "connecting", attempt: 1 }))).toEqual({
      phase: "connecting",
      error: null,
      traceId: null,
    });
    expect(
      presentConnectionState(
        supervisorState({
          phase: "connecting",
          attempt: 2,
          lastFailure: new ConnectionTransientError({
            reason: "transport",
            detail: "Socket closed.",
            traceId: "trace-previous",
          }),
        }),
      ),
    ).toEqual({
      phase: "reconnecting",
      error: "Socket closed.",
      failureReason: "transport",
      traceId: "trace-previous",
    });
    expect(
      presentConnectionState(
        supervisorState({
          phase: "backoff",
          attempt: 2,
          retryAt: 1,
          lastFailure: new ConnectionTransientError({
            reason: "transport",
            detail: "Disconnected.",
            traceId: "trace-1",
          }),
        }),
      ),
    ).toEqual({
      phase: "reconnecting",
      error: "Disconnected.",
      failureReason: "transport",
      traceId: "trace-1",
    });
  });

  it("settles a host past its grace period as offline and a refused credential as re-pair", () => {
    const hostDown = new ConnectionTransientError({
      reason: "remote-unavailable",
      detail: "The host is down.",
      hop: "server",
    });
    for (const phase of ["connecting", "backoff"] as const) {
      const connection = presentConnectionState(
        supervisorState({
          phase,
          attempt: 6,
          generation: 1,
          lastFailure: hostDown,
          unreachable: true,
          lastConnectedAt: 1_000,
        }),
      );
      expect(connection).toEqual({
        phase: "offline",
        error: null,
        traceId: null,
        failureReason: "remote-unavailable",
        unreachable: true,
        lastConnectedAt: 1_000,
      });
      expect(connectionStatusText(connection)).toBe("Offline");
    }

    const refused = (hop: "server") =>
      presentConnectionState(
        supervisorState({
          phase: "blocked",
          lastFailure: new ConnectionBlockedError({
            reason: "authentication",
            detail: "The environment credential is invalid.",
            hop,
          }),
        }),
      );
    expect(refused("server")).toMatchObject({ phase: "error", needsPairing: true });
    expect(connectionStatusText(refused("server"))).toBe("Needs pairing again");
  });
});
