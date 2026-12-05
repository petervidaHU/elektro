import {
  CONDUCTORS,
  routeEnd,
  sameCell,
  type Conductor,
  type Connector,
  type Design,
  type DesignCable,
  type PlayableLevel,
} from "./level.js";

/**
 * Junction-box wiring (docs/POWER_DEFENCE.md §7.4a, Q39): the player joins
 * the cables' conductors wire by wire with connectors. Nothing is refused or
 * flagged while building; this module works out what the wiring does at
 * power-on.
 *
 * Each conductor of each cable carries a set of the supply's conductors: the
 * board feeds L, N and PE onto L, N and PE. In a box, a connector joins every
 * wire in it, so the wires leaving through it carry what the wires arriving in
 * it carry together. A wire in no connector carries nothing.
 *
 * What follows, stated so the game never teaches something false:
 * - L and N meeting in a connector is a short circuit, L and PE an earth fault
 *   through the protective conductor; both sit at the far end of the cable
 *   feeding the box, where the solver computes the fault current.
 * - N and PE joined after the board: everything works, but it is forbidden.
 * - A load works when one terminal gets L and the other gets a way back (N, or
 *   PE, which is reported). Swapped terminals work with reversed polarity.
 * - The PE terminal is checked on its own: missing, live (L) or on N.
 */

export type LoadWiringIssue =
  /** Neither terminal gets L: the load is dark. */
  | "no-line"
  /** L arrives but there is no way back: dark, yet live. */
  | "open-neutral"
  /** Works, but L and N are swapped. */
  | "polarity"
  /** Works, but the current returns through PE instead of N. */
  | "pe-as-neutral"
  /** No protective conductor at the load. */
  | "no-pe"
  /** The protective-conductor terminal carries L: the casing is live. */
  | "live-casing"
  /** The protective-conductor terminal is on N, not on PE. */
  | "pe-on-neutral";

export type WiringFaultKind = "short-circuit" | "earth-fault";

export interface WiringFault {
  boxId: string;
  /** The cable feeding the box: the fault is at its far end. */
  cableId: string;
  kind: WiringFaultKind;
}

export interface LoadWiring {
  /** The wiring gives the load a circuit (before any breaker trips). */
  energised: boolean;
  issues: LoadWiringIssue[];
}

export interface WiringReport {
  faults: WiringFault[];
  /** Boxes where N and PE are joined. */
  nPeJoinedBoxIds: string[];
  /** Every load at the end of a cable the board reaches. */
  loads: Record<string, LoadWiring>;
}

/** The connectors of a box wired straight through: every L together, every N together, every PE together. */
export const straightThrough = (cableIds: readonly string[]): Connector[] =>
  CONDUCTORS.map((conductor) => ({ wires: cableIds.map((cableId) => ({ cableId, conductor })) }));

type Carried = Record<Conductor, Set<Conductor>>;

const has = (set: ReadonlySet<Conductor>, conductor: Conductor) => set.has(conductor);
const mixes = (set: ReadonlySet<Conductor>, a: Conductor, b: Conductor) => set.has(a) && set.has(b);

export function analyseWiring(level: PlayableLevel, design: Design): WiringReport {
  const report: WiringReport = { faults: [], nPeJoinedBoxIds: [], loads: {} };
  const carried = new Map<string, Carried>();
  const leaving = (cell: DesignCable["route"][number]) => design.cables.filter((cable) => sameCell(cable.route[0]!, cell));

  const queue: DesignCable[] = leaving(level.board.cell);
  for (const cable of queue) {
    carried.set(cable.id, { L: new Set(["L"]), N: new Set(["N"]), PE: new Set(["PE"]) });
  }

  const visited = new Set<string>();
  while (queue.length > 0) {
    const cable = queue.shift()!;
    if (visited.has(cable.id)) continue;
    visited.add(cable.id);
    const incoming = carried.get(cable.id)!;
    const end = routeEnd(cable.route);

    const load = design.loads.find((item) => sameCell(item.cell, end));
    if (load) {
      report.loads[load.id] = loadWiring(incoming);
      continue;
    }
    const box = design.boxes.find((item) => sameCell(item.cell, end));
    if (!box) continue;

    const outgoing = leaving(box.cell).filter((next) => next.id !== cable.id && !visited.has(next.id));
    for (const next of outgoing) carried.set(next.id, { L: new Set(), N: new Set(), PE: new Set() });

    const newFaults = new Set<WiringFaultKind>();
    let nPeJoined = false;
    for (const connector of box.connectors) {
      const arriving = connector.wires.filter((wire) => wire.cableId === cable.id).map((wire) => incoming[wire.conductor]);
      const union = new Set<Conductor>(arriving.flatMap((set) => [...set]));
      // A new mix happens here only if no single arriving wire carried it already.
      const meetsHere = (a: Conductor, b: Conductor) => mixes(union, a, b) && !arriving.some((set) => mixes(set, a, b));
      if (meetsHere("L", "N")) newFaults.add("short-circuit");
      else if (meetsHere("L", "PE")) newFaults.add("earth-fault");
      else if (!has(union, "L") && meetsHere("N", "PE")) nPeJoined = true;

      for (const wire of connector.wires) {
        const target = carried.get(wire.cableId);
        if (wire.cableId === cable.id || !target || !outgoing.some((next) => next.id === wire.cableId)) continue;
        union.forEach((conductor) => target[wire.conductor].add(conductor));
      }
    }
    for (const kind of ["short-circuit", "earth-fault"] as const) {
      if (newFaults.has(kind)) report.faults.push({ boxId: box.id, cableId: cable.id, kind });
    }
    if (nPeJoined) report.nPeJoinedBoxIds.push(box.id);
    queue.push(...outgoing);
  }
  return report;
}

function loadWiring(terminals: Carried): LoadWiring {
  const { L: line, N: neutral, PE: pe } = terminals;
  const returns = (set: ReadonlySet<Conductor>) => has(set, "N") || has(set, "PE");
  const straight = has(line, "L") && returns(neutral);
  const swapped = !straight && has(neutral, "L") && returns(line);
  const energised = straight || swapped;

  const issues: LoadWiringIssue[] = [];
  if (!energised) {
    issues.push(has(line, "L") || has(neutral, "L") ? "open-neutral" : "no-line");
  } else {
    if (swapped) issues.push("polarity");
    if (!has(swapped ? line : neutral, "N")) issues.push("pe-as-neutral");
  }
  if (has(pe, "L")) issues.push("live-casing");
  else if (pe.size === 0) issues.push("no-pe");
  else if (!has(pe, "PE")) issues.push("pe-on-neutral");
  return { energised, issues };
}
