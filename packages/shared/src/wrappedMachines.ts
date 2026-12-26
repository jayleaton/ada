import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { EnvironmentMachineKind } from "@t3tools/contracts/environment";
import type { UsageSummary } from "@t3tools/contracts/usage";
import type { WrappedHistory } from "@t3tools/contracts/wrapped";

export interface WrappedMachine {
  readonly id: string;
  readonly label: string;
  readonly kind: EnvironmentMachineKind;
  /** API-price USD of what Ada ran. */
  readonly t3Usd: number;
  /** API-price USD in every tool, or Ada's alone when nothing else could be read. */
  readonly usd: number;
  readonly countsOtherTools: boolean;
  /** False when more was spent there than could be counted, which also makes the share wrong. */
  readonly isComplete: boolean;
}

export interface WrappedMachines {
  /** Most first. */
  readonly list: ReadonlyArray<WrappedMachine>;
  readonly t3Usd: number;
  readonly usd: number;
  readonly countsOtherTools: boolean;
  /** False when a machine is missing here or has more than could be counted. */
  readonly isComplete: boolean;
}

export interface WrappedMachineSource {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly kind: EnvironmentMachineKind;
  readonly history: WrappedHistory;
  /** Null when its usage was not read. */
  readonly usage: UsageSummary | null;
  /** At least one agent there may not be read, by an answer or for want of one. */
  readonly hasUnreadAgents: boolean;
}
