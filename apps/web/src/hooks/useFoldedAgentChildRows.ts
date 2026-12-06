import * as Schema from "effect/Schema";

import { useLocalStorage, writeLocalStorageValue } from "./useLocalStorage";

// Child rows on Agents board cards whose own children are folded away.
const FOLDED_CHILD_ROWS_KEY = "t3code:agents:folded-child-rows";
const NO_FOLDED_ROWS: readonly string[] = [];
const FOLDED_CHILD_ROWS_SCHEMA = Schema.Array(Schema.String);

/** Keys (`environmentId:threadId`) of child rows whose children are folded, saved per device. */
export function useFoldedAgentChildRows(): ReadonlySet<string> {
  return new Set(
    useLocalStorage(FOLDED_CHILD_ROWS_KEY, NO_FOLDED_ROWS, FOLDED_CHILD_ROWS_SCHEMA)[0],
  );
}

/** Folds `keys` when `fold` is true, else unfolds them. */
export function setAgentChildRowsFolded(keys: readonly string[], fold: boolean) {
  writeLocalStorageValue(
    FOLDED_CHILD_ROWS_KEY,
    (current) => {
      const next = new Set(current);
      for (const key of keys) {
        if (fold) next.add(key);
        else next.delete(key);
      }
      return [...next];
    },
    NO_FOLDED_ROWS,
    FOLDED_CHILD_ROWS_SCHEMA,
  );
}
