import { powerDefence } from "@elektro/shared";

/**
 * Build mode of the power-defence game (docs/POWER_DEFENCE.md §7.2, §7.4a):
 * pure helpers over the player's `Design`. The canvas only draws and reports
 * taps, the parts library picks a tool; every change to the design and every
 * number goes through here and the shared engine.
 */
type Cell = powerDefence.Cell;
type Design = powerDefence.Design;
type Level = powerDefence.PlayableLevel;

export const emptyDesign = (): Design => ({ circuits: [], loads: [], boxes: [], cables: [] });

const same = (a: Cell, b: Cell) => a[0] === b[0] && a[1] === b[1];
const end = (route: readonly Cell[]) => route[route.length - 1]!;

/** Two taps make a route: straight when aligned, otherwise one turn, along the row first. */
export function autoRoute(from: Cell, to: Cell): Cell[] | null {
  if (same(from, to)) return null;
  if (from[0] === to[0] || from[1] === to[1]) return [from, to];
  return [from, [to[0], from[1]], to];
}

/** Cells a new cable may start from: the board, then every junction box. */
export function cableStarts(level: Level, design: Design): Cell[] {
  return [level.board.cell, ...design.boxes.map((box) => box.cell)];
}

/** The next free id with a prefix; ids are never reused, so removed and new items never mix up. */
function nextId(prefix: string, taken: readonly string[]): string {
  const numbers = taken.filter((id) => id.startsWith(prefix)).map((id) => Number(id.slice(prefix.length)) || 0);
  return `${prefix}${Math.max(0, ...numbers) + 1}`;
}

const LOAD_PREFIX: Record<powerDefence.LoadKind, string> = { lamp: "l", "heat-tower": "t" };

export type PlaceError = "cell-taken" | "cell-off-grid" | "cell-blocked" | "inventory-empty";
export type PlaceResult = { design: Design } | { error: PlaceError };

export function placeable(level: Level, design: Design, cell: Cell): PlaceError | null {
  if (cell[0] >= level.grid.width || cell[1] >= level.grid.height) return "cell-off-grid";
  if (powerDefence.nodeAt(level, design, cell).kind !== "empty") return "cell-taken";
  return powerDefence.blockedCell(level, cell) ? "cell-blocked" : null;
}

/** What is left to place of each inventory item. */
export function remainingInventory(level: Level, design: Design): { optionId: string; left: number }[] {
  return level.inventory.map((entry) => ({
    optionId: entry.optionId,
    left: Math.max(0, entry.count - design.loads.filter((load) => load.optionId === entry.optionId).length),
  }));
}

export function placeLoad(level: Level, design: Design, optionId: string, cell: Cell): PlaceResult {
  const option = level.loadOptions.find((item) => item.id === optionId);
  const left = remainingInventory(level, design).find((entry) => entry.optionId === optionId)?.left ?? 0;
  if (!option || left === 0) return { error: "inventory-empty" };
  const blocked = placeable(level, design, cell);
  if (blocked) return { error: blocked };
  const id = nextId(LOAD_PREFIX[option.kind], design.loads.map((load) => load.id));
  return { design: { ...design, loads: [...design.loads, { id, optionId, cell }] } };
}

export function placeBox(level: Level, design: Design, cell: Cell, connectorOptionId: string): PlaceResult {
  const blocked = placeable(level, design, cell);
  if (blocked) return { error: blocked };
  const id = nextId("x", design.boxes.map((box) => box.id));
  return { design: { ...design, boxes: [...design.boxes, { id, cell, connectorOptionId }] } };
}

export const setConnector = (design: Design, boxId: string, connectorOptionId: string): Design => ({
  ...design,
  boxes: design.boxes.map((box) => (box.id === boxId ? { ...box, connectorOptionId } : box)),
});

export function addCircuit(design: Design, breakerOptionId: string): { design: Design; circuitId: string } {
  const circuitId = nextId("c", design.circuits.map((c) => c.id));
  return { design: { ...design, circuits: [...design.circuits, { id: circuitId, breakerOptionId }] }, circuitId };
}

export function addCable(design: Design, cable: Omit<powerDefence.DesignCable, "id">): Design {
  const id = nextId("k", design.cables.map((c) => c.id));
  return { ...design, cables: [...design.cables, { id, ...cable }] };
}

/** Removes one cable; what it fed stays in place, unconnected. */
export const removeCable = (design: Design, cableId: string): Design => ({
  ...design,
  cables: design.cables.filter((cable) => cable.id !== cableId),
});

/** The delete tool: removes the load or box on a cell with every cable at it; null if nothing removable is there. */
export function removeAt(level: Level, design: Design, cell: Cell): Design | null {
  const node = powerDefence.nodeAt(level, design, cell);
  if (node.kind !== "box" && node.kind !== "load") return null;
  return {
    ...design,
    loads: design.loads.filter((load) => !same(load.cell, cell)),
    boxes: design.boxes.filter((box) => !same(box.cell, cell)),
    cables: design.cables.filter((cable) => !same(cable.route[0]!, cell) && !same(end(cable.route), cell)),
  };
}

/** Removes a circuit (its breaker) and the cables it feeds from the board. */
export const removeCircuit = (design: Design, circuitId: string): Design => ({
  ...design,
  circuits: design.circuits.filter((circuit) => circuit.id !== circuitId),
  cables: design.cables.filter((cable) => cable.circuitId !== circuitId),
});

export const setBreaker = (design: Design, circuitId: string, breakerOptionId: string): Design => ({
  ...design,
  circuits: design.circuits.map((circuit) => (circuit.id === circuitId ? { ...circuit, breakerOptionId } : circuit)),
});

export const setCableOption = (design: Design, cableId: string, cableOptionId: string): Design => ({
  ...design,
  cables: design.cables.map((cable) => (cable.id === cableId ? { ...cable, cableOptionId } : cable)),
});

/** The circuit a cable belongs to, following the feeding cables back through the boxes to the board. */
export function circuitOf(level: Level, design: Design, cableId: string): string | undefined {
  const seen = new Set<string>();
  let cable = design.cables.find((item) => item.id === cableId);
  while (cable && !seen.has(cable.id)) {
    seen.add(cable.id);
    const start = cable.route[0]!;
    if (same(start, level.board.cell)) return cable.circuitId;
    cable = design.cables.find((item) => same(end(item.route), start));
  }
  return undefined;
}

export interface Preview {
  cost: number;
  issues: powerDefence.DesignIssue[];
  unconnectedLoadIds: string[];
  /** Null when the layout cannot be solved (an issue other than budget or connectors). */
  solution: powerDefence.CircuitSolutionSet | null;
}

const PREVIEW_ALLOWED = new Set<powerDefence.DesignIssueCode>(["over-budget", "box-no-connector", "box-ports"]);

/** Live readout: cost, issues and the solved circuit, even over budget or with connectors missing. */
export function preview(level: Level, design: Design): Preview {
  const issues = powerDefence.checkDesign(level, design);
  const cost = powerDefence.designCost(level, design);
  if (issues.some((issue) => !PREVIEW_ALLOWED.has(issue.code))) {
    return { cost, issues, unconnectedLoadIds: design.loads.map((load) => load.id), solution: null };
  }
  const { network, unconnectedLoadIds } = powerDefence.buildNetwork(level, design, { preview: true });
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
export function hiddenReadouts(level: Level, design: Design): HiddenReadouts {
  const { prediction } = level;
  if (prediction.quantity === "total-current") return { totalCurrent: true, loadCurrent: [], loadDrop: [] };
  const loadId = powerDefence.predictionLoadId(level, design);
  const ids = loadId ? [loadId] : [];
  if (prediction.quantity === "load-current") return { totalCurrent: false, loadCurrent: ids, loadDrop: [] };
  return { totalCurrent: false, loadCurrent: [], loadDrop: ids };
}

export interface PlacedLoad {
  id: string;
  kind: powerDefence.LoadKind;
}

/** The placed loads with their kind, in placement order. */
export function placedLoads(level: Level, design: Design): PlacedLoad[] {
  return design.loads.flatMap((load) => {
    const kind = level.loadOptions.find((option) => option.id === load.optionId)?.kind;
    return kind ? [{ id: load.id, kind }] : [];
  });
}

/** How a load is named on screen: its kind and its number among loads of that kind ("2. lámpa"). */
export function loadName(loads: readonly PlacedLoad[], loadId: string): { kind: powerDefence.LoadKind; n: number } | null {
  const load = loads.find((item) => item.id === loadId);
  if (!load) return null;
  return { kind: load.kind, n: loads.filter((item) => item.kind === load.kind).indexOf(load) + 1 };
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
