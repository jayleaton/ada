import { EnvironmentAuthInvalidError } from "@t3tools/contracts/environmentHttp";
import { describe, expect, it } from "@effect/vitest";

import { isHostCredentialRefusal, mapRemoteEnvironmentError } from "./errors.ts";

describe("mapRemoteEnvironmentError", () => {
  it("names a revoked pairing", () => {
    const mapped = mapRemoteEnvironmentError(
      new EnvironmentAuthInvalidError({
        code: "auth_invalid",
        reason: "invalid_credential",
        sessionFailureReason: "revoked",
        traceId: "trace-1",
      }),
    );
    expect(mapped).toMatchObject({ failureCause: "pairing_revoked", hop: "server" });
  });

  it("maps expired and revoked sessions to their own causes", () => {
    const expired = mapRemoteEnvironmentError(
      new EnvironmentAuthInvalidError({
        code: "auth_invalid",
        reason: "invalid_credential",
        credentialFailureReason: "session_expired",
        traceId: "trace-expired",
      }),
    );
    expect(expired).toMatchObject({
      _tag: "ConnectionBlockedError",
      reason: "authentication",
      failureCause: "session_expired",
      detail: "The environment session has expired.",
      hop: "server",
    });
    expect(isHostCredentialRefusal(expired)).toBe(true);

    const revoked = mapRemoteEnvironmentError(
      new EnvironmentAuthInvalidError({
        code: "auth_invalid",
        reason: "invalid_credential",
        credentialFailureReason: "session_revoked",
        traceId: "trace-revoked",
      }),
    );
    expect(revoked).toMatchObject({
      _tag: "ConnectionBlockedError",
      reason: "authentication",
      failureCause: "session_revoked",
      detail: "The environment session was revoked.",
    });
    expect(isHostCredentialRefusal(revoked)).toBe(true);
  });

  it("maps missing credentials to their own cause", () => {
    expect(
      mapRemoteEnvironmentError(
        new EnvironmentAuthInvalidError({
          code: "auth_invalid",
          reason: "missing_credential",
          traceId: "trace-missing",
        }),
      ),
    ).toMatchObject({
      _tag: "ConnectionBlockedError",
      reason: "authentication",
      failureCause: "missing_credential",
      detail: "The environment did not receive credentials for this request.",
    });
  });
});
