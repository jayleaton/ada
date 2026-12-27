import type { McpGatewayProfile } from "@t3tools/contracts/settings";
import * as Schema from "effect/Schema";
import { useLocalStorage } from "../../hooks/useLocalStorage";

const agentOrderSchema = Schema.Array(Schema.String);
const emptyAgentOrder: readonly string[] = [];

/** The agents in this device's saved rail order; ones it has not placed come last. */
export function useAgentOrder(profiles: readonly McpGatewayProfile[]) {
  const [order, setOrder] = useLocalStorage(
    "t3code:agents:column-order",
    emptyAgentOrder,
    agentOrderSchema,
  );
  const ranks = new Map(order.map((id, index) => [id, index]));
  const orderedProfiles = profiles.toSorted(
    (a, b) => (ranks.get(a.profileId) ?? order.length) - (ranks.get(b.profileId) ?? order.length),
  );
  /** Swaps two neighbouring agents in the saved order. */
  const swapAgents = (first: string, second: string | undefined) => {
    if (second === undefined) return;
    const ids = orderedProfiles.map((profile) => profile.profileId);
    const a = ids.indexOf(first);
    const b = ids.indexOf(second);
    if (a < 0 || b < 0) return;
    [ids[a], ids[b]] = [second, first];
    setOrder(ids);
  };
  return { orderedProfiles, swapAgents };
}
