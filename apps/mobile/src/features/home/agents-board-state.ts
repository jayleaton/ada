import * as Atom from "effect/reactivity/Atom";

/** One selection survives phone/tablet layout changes and thread navigation. */
export const agentsBoardSelectionAtom = Atom.make<{
  readonly tab: "agents" | "threads";
  readonly profileId: string | null;
}>({ tab: "agents", profileId: null }).pipe(Atom.keepAlive);
