import { powerDefence } from "@elektro/shared";

/**
 * Build mode of the power-defence game (docs/POWER_DEFENCE.md §7.2, PD3): pure
 * helpers over the player's `Design`. The canvas only draws and reports taps;
 * every change to the design and every number goes through here and the
 * shared engine.
 */
type Cell = powerDefence.Cell;
type Design = powerDefence.Design;
type Level = powerDefence.PlayableLevel;

export const emptyDesign = (): Design => ({ circuits: [], cables: [] });

const same = (a: Cell, b: Cell) => a[0] === b[0] && a[1] === b[1];
const end = (route: readonly Cell[]) => route[route.length - 1]!;

/** Two taps make a route: straight when aligned, otherwise one turn, along the row first. */
export function autoRoute(from: Cell, to: Cell): Cell[] | null {
  if (same(from, to)) return null;
  if (from[0] === to[0] || from[1] === to[1]) return [from, to];
  return [from, [to[0], from[1]], to];
}

/** Cells a new cable may start from: the board, then the far end of every cable. */
export function cableStarts(level: Level, design: Design): Cell[] {
  const starts: Cell[] = [level.board];
  for (const cable of design.cables) {
    const cell = end(cable.route);
    if (!starts.some((start) => same(start, cell))) starts.push(cell);
  }
  return starts;
}

export type Feed = { kind: "board" } | { kind: "cable"; cableId: string };

/** What a cable started at `cell` would be fed from, or null if it cannot start there. */
export function feedAt(level: Level, design: Design, cell: Cell): Feed | null {
  if (same(cell, level.board)) return { kind: "board" };
  const cable = design.cables.find((item) => same(end(item.route), cell));
  return cable ? { kind: "cable", cableId: cable.id } : null;
}

/** The next free id with a prefix; ids are never reused, so removed and new items never mix up. */
function nextId(prefix: string, taken: readonly string[]): string {
  const numbers = taken.filter((id) => id.startsWith(prefix)).map((id) => Number(id.slice(prefix.length)) || 0);
  return `${prefix}${Math.max(0, ...numbers) + 1}`;
}

export function addCircuit(design: Design, breakerOptionId: string): { design: Design; circuitId: string } {
  const circuitId = nextId("c", design.circuits.map((c) => c.id));
  return { design: { ...design, circuits: [...design.circuits, { id: circuitId, breakerOptionId }] }, circuitId };
}

export function addCable(design: Design, cable: Omit<powerDefence.DesignCable, "id">): Design {
  const id = nextId("k", design.cables.map((c) => c.id));
  return { ...design, cables: [...design.cables, { id, ...cable }] };
}

/** Removes a cable and everything fed from it. */
export function removeCable(design: Design, cableId: string): Design {
  const removed = new Set([cableId]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const cable of design.cables) {
      if (!removed.has(cable.id) && "cableId" in cable.feed && removed.has(cable.feed.cableId)) {
        removed.add(cable.id);
        grew = true;
      }
    }
  }
  return { ...design, cables: design.cables.filter((cable) => !removed.has(cable.id)) };
}

/** Removes a circuit and all its cables. */
export function removeCircuit(design: Design, circuitId: string): Design {
  const roots = design.cables.filter((cable) => "circuitId" in cable.feed && cable.feed.circuitId === circuitId);
  const withoutCables = roots.reduce((current, root) => removeCable(current, root.id), design);
  return { ...withoutCables, circuits: withoutCables.circuits.filter((circuit) => circuit.id !== circuitId) };
}

export const setBreaker = (design: Design, circuitId: string, breakerOptionId: string): Design => ({
  ...design,
  circuits: design.circuits.map((circuit) => (circuit.id === circuitId ? { ...circuit, breakerOptionId } : circuit)),
});

export const setCableOption = (design: Design, cableId: string, cableOptionId: string): Design => ({
  ...design,
  cables: design.cables.map((cable) => (cable.id === cableId ? { ...cable, cableOptionId } : cable)),
});

/** The circuit a cable belongs to, following its feeds back to the board. */
export function circuitOf(design: Design, cableId: string): string | undefined {
  const seen = new Set<string>();
  let cable = design.cables.find((item) => item.id === cableId);
  while (cable && !seen.has(cable.id)) {
    seen.add(cable.id);
    if ("circuitId" in cable.feed) return cable.feed.circuitId;
    const parentId: string = cable.feed.cableId;
    cable = design.cables.find((item) => item.id === parentId);
  }
  return undefined;
}

export interface Preview {
  cost: number;
  issues: powerDefence.DesignIssue[];
  unconnectedLoadIds: string[];
  /** Null when the design cannot be solved (an issue other than the budget). */
  solution: powerDefence.CircuitSolutionSet | null;
}

/** Live readout: cost, issues and the solved circuit, even over budget. */
export function preview(level: Level, design: Design): Preview {
  const issues = powerDefence.checkDesign(level, design);
  const cost = powerDefence.designCost(level, design);
  if (issues.some((issue) => issue.code !== "over-budget")) {
    return { cost, issues, unconnectedLoadIds: level.loads.map((load) => load.id), solution: null };
  }
  const { network, unconnectedLoadIds } = powerDefence.buildNetwork(level, design, { allowOverBudget: true });
  return { cost, issues, unconnectedLoadIds, solution: powerDefence.solveCircuit(network) };
}

export interface HiddenReadouts {
  /** Total and per-circuit currents. */
  totalCurrent: boolean;
  loadCurrent: string[];
  /** Drop, drop % and voltage at these loads. */
  loadDrop: string[];
}

/** The readout must not give away the value the student predicts before power-on. */
export function hiddenReadouts(prediction: Level["prediction"]): HiddenReadouts {
  if (!("loadId" in prediction)) return { totalCurrent: true, loadCurrent: [], loadDrop: [] };
  if (prediction.quantity === "load-current") return { totalCurrent: false, loadCurrent: [prediction.loadId], loadDrop: [] };
  return { totalCurrent: false, loadCurrent: [], loadDrop: [prediction.loadId] };
}

/** How a load is named on screen: its kind and its number among loads of that kind ("Lámpa 2"). */
export function loadName(level: { loads: readonly { id: string; kind: powerDefence.LoadKind }[] }, loadId: string): { kind: powerDefence.LoadKind; n: number } | null {
  const load = level.loads.find((item) => item.id === loadId);
  if (!load) return null;
  return { kind: load.kind, n: level.loads.filter((item) => item.kind === load.kind).indexOf(load) + 1 };
}

const designKey = (levelId: string) => `power-defence:design:${levelId}`;

/** The design survives a trip to the results screen and back (this browser tab only). */
export function loadSavedDesign(storage: Pick<Storage, "getItem">, levelId: string): Design | null {
  try {
    const raw = storage.getItem(designKey(levelId));
    if (!raw) return null;
    const parsed = powerDefence.designSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

export function saveDesign(storage: Pick<Storage, "setItem">, levelId: string, design: Design): void {
  storage.setItem(designKey(levelId), JSON.stringify(design));
}
