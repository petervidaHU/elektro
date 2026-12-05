import { z } from "zod";
import { TOPIC_IDS, type TopicId } from "../../syllabus/topics.js";
import {
  CONDUCTOR_MATERIALS,
  RESISTIVITY_AT_OPERATING_TEMPERATURE,
  STANDARD_CROSS_SECTIONS_MM2,
} from "../../reference/conductors.js";
import {
  REQUIRED_TABLES,
  requirementStates,
  unmetRequirements,
  type ListedTableState,
  type RequiredTableKey,
} from "../../reference/required.js";
import { CalculationInputError } from "../../calc/voltage-drop.js";
import { powerSinglePhase } from "../../calc/physics.js";
import { solveCircuit, type CableRun, type Network } from "./circuit.js";
import { catalogPart } from "./parts.js";
// wiring.ts imports this module too; it is only called inside functions, so the cycle is safe.
import { analyseWiring } from "./wiring.js";

/**
 * Power-defence level files and the player's design (docs/POWER_DEFENCE.md
 * §7.1-7.2, PD2).
 *
 * A level is a job: a grid with the board and the loads' sites, the supply and
 * the devices and cables on offer, a budget and one prediction. Every
 * electrical number in it is either physics (computed by the engine) or a
 * **job spec** (class B): shown to the student as this job's requirement or
 * device data, never as a standard value. Tier 3+ levels also need verified
 * reference tables (class C) and stay locked until those are verified.
 *
 * Texts are not in the file: they are i18n keys derived from the level id.
 * Game-only numbers (budget, costs) are never electrical quantities.
 *
 * Parse a file with `levelSchema`, then run `checkLevel` for the rules a
 * schema cannot express.
 */

const idSchema = z
  .string()
  .min(1)
  .max(60)
  .regex(/^[a-z0-9]+(?:[-.][a-z0-9]+)*$/, "id");

/** [x, y], 0-based, x to the right, y down. */
const cellSchema = z.tuple([z.number().int().min(0), z.number().int().min(0)]);
export type Cell = z.infer<typeof cellSchema>;

const positive = z.number().positive().finite();
const cost = z.number().int().min(0);

const breakerSchema = z.object({
  id: idSchema,
  rating_A: positive,
  overloadTripCurrent_A: positive,
  instantTripCurrent_A: positive,
});

/**
 * Load kinds. A turret is a real kind of load with a made-up weapon (§7.4b):
 * the heat tower is a heating resistor, so it fits the resistive solver.
 */
export const LOAD_KINDS = ["lamp", "heat-tower"] as const;
export type LoadKind = (typeof LOAD_KINDS)[number];
export const TURRET_KINDS: readonly LoadKind[] = ["heat-tower"];

/** Zombie kinds (§7.4b, Q36): each punishes a real mistake. More join with later tiers. */
export const ZOMBIE_KINDS = ["walker", "cable-biter"] as const;
export type ZombieKind = (typeof ZOMBIE_KINDS)[number];

/**
 * The night (PD4). Everything here is game-only (§3: zombie health, speeds,
 * turret damage, light radius are never shown as electrical values), except
 * `overloadTripDelay_s`: a stated game simplification of the breaker's
 * time-current behaviour (§7.1), listed in the level's `verify` items.
 */
const zombieSchema = z.object({
  health: positive.max(1000),
  speed_cellsPerS: positive.max(10),
  /** Damage to the store per second while at it. */
  damagePerS: positive.max(1000),
  /** How long carrying a crate off takes once at it (default 0: at once). */
  carryTime_s: z.number().min(0).max(60).optional(),
  /** Cable biters: how long a bite through the insulation takes. */
  biteTime_s: positive.max(60).optional(),
});
export const nightSchema = z.object({
  duration_s: positive.max(600),
  overloadTripDelay_s: positive.max(60),
  storeHealth: positive.max(10_000),
  zombies: z.object(Object.fromEntries(ZOMBIE_KINDS.map((kind) => [kind, zombieSchema.optional()])) as Record<ZombieKind, z.ZodOptional<typeof zombieSchema>>),
  waves: z
    .array(z.object({ at_s: z.number().min(0).finite(), kind: z.enum(ZOMBIE_KINDS), count: z.number().int().min(1).max(30) }))
    .min(1)
    .max(30),
  /** Lit radius of a lamp at its rated power, in cells; it follows delivered power. */
  lamp: z.object({ radius_cells: positive.max(12) }),
  /** Per turret kind, at rated power: reach in cells and damage per second (game-only). */
  turrets: z.object({ "heat-tower": z.object({ range_cells: positive.max(12), damagePerS: positive.max(1000) }) }),
});
export type Night = z.infer<typeof nightSchema>;

export const PREDICTION_QUANTITIES = [
  "total-current",
  "load-current",
  "load-voltage-drop",
  "load-voltage-drop-percent",
] as const;
export type PredictionQuantity = (typeof PREDICTION_QUANTITIES)[number];

/**
 * The topic a prediction counts towards (docs/POWER_DEFENCE.md §7.3): currents
 * are I = P / U (power), drops are the voltage-drop calculation.
 */
export const PREDICTION_TOPIC: Record<PredictionQuantity, TopicId> = {
  "total-current": "power-and-energy",
  "load-current": "power-and-energy",
  "load-voltage-drop": "voltage-drop",
  "load-voltage-drop-percent": "voltage-drop",
};

export const predictionTopic = (prediction: Level["prediction"]): TopicId =>
  PREDICTION_TOPIC[prediction.quantity];

const predictionSchema = z.union([
  z.object({ quantity: z.literal("total-current") }),
  z.object({
    quantity: z.enum(["load-current", "load-voltage-drop", "load-voltage-drop-percent"]),
    /** A load option the inventory holds exactly once ("the heat tower"): the player decides where it stands. */
    optionId: idSchema,
  }),
]);

/**
 * Map pieces of the store yard (§7.4b). They have no electrical meaning: they
 * only take up cells, so no load or junction box stands on them. Cables may
 * cross them. The store houses the meter and the board.
 */
export const STRUCTURE_KINDS = ["store", "wall", "fence"] as const;
export type StructureKind = (typeof STRUCTURE_KINDS)[number];

/**
 * The conductors of a single-phase cable: line, neutral and protective
 * conductor. In a junction box the player joins them wire by wire with
 * connectors (docs/POWER_DEFENCE.md §7.4a, Q39).
 */
export const CONDUCTORS = ["L", "N", "PE"] as const;
export type Conductor = (typeof CONDUCTORS)[number];

const MAX_CIRCUITS = 8;
const MAX_CABLES = 30;
const MAX_PARTS = 16;
const MAX_WAYPOINTS = 20;
/** Every wire of a busy box fits: 8 cables x 3 conductors. */
const MAX_WIRES_PER_BOX = 24;

/** One end of one conductor of a cable, inside the box the cable starts or ends in. */
export const wireSchema = z.object({ cableId: idSchema, conductor: z.enum(CONDUCTORS) });
export type Wire = z.infer<typeof wireSchema>;
/**
 * A connector (WAGO-type) joins the wires put in it. Free, unlimited, and of
 * any size (Q39); modelled as ideal: no resistance, no rated current.
 */
export const connectorSchema = z.object({ wires: z.array(wireSchema).min(1).max(MAX_WIRES_PER_BOX) });
export type Connector = z.infer<typeof connectorSchema>;

export const designSchema = z.object({
  /** Breakers placed in the board, one circuit each. */
  circuits: z.array(z.object({ id: idSchema, breakerOptionId: idSchema })).max(MAX_CIRCUITS),
  /** Inventory loads the player has placed. */
  loads: z.array(z.object({ id: idSchema, optionId: idSchema, cell: cellSchema })).max(MAX_PARTS),
  /** Junction boxes, with the connectors the player has wired in them (none yet: nothing passes on). */
  boxes: z
    .array(
      z.object({
        id: idSchema,
        cell: cellSchema,
        connectors: z.array(connectorSchema).max(MAX_WIRES_PER_BOX).default([]),
      }),
    )
    .max(MAX_PARTS),
  cables: z
    .array(
      z.object({
        id: idSchema,
        cableOptionId: idSchema,
        /** Waypoints from the start (board or box) to the end (box or load); consecutive points share a row or column. */
        route: z.array(cellSchema).min(2).max(MAX_WAYPOINTS),
        /** Only for a cable that starts at the board: the circuit (breaker) it hangs on. */
        circuitId: idSchema.optional(),
      }),
    )
    .max(MAX_CABLES),
});
export type Design = z.infer<typeof designSchema>;
export type DesignCable = Design["cables"][number];
export type DesignLoad = Design["loads"][number];
export type DesignBox = Design["boxes"][number];

const requiredTableKeys = REQUIRED_TABLES.map((table) => table.key) as [RequiredTableKey, ...RequiredTableKey[]];

export const levelSchema = z.object({
  id: idSchema,
  tier: z.number().int().min(1).max(6),
  topics: z.array(z.enum(TOPIC_IDS)).min(1),
  requiresTables: z.array(z.enum(requiredTableKeys)),
  grid: z.object({
    width: z.number().int().min(2).max(16),
    height: z.number().int().min(2).max(24),
    /** Route length of one grid step, m (job spec). */
    cellLength_m: positive,
  }),
  board: z.object({
    cell: cellSchema,
    /** Breaker slots: one circuit each (game-only). */
    slots: z.number().int().min(1).max(MAX_CIRCUITS),
  }),
  supply: z.object({
    nominalVoltage_V: positive,
    /** Loop impedance at the board, ohm (job spec: "measured at the board"). */
    loopImpedance_ohm: positive,
    mainBreaker: breakerSchema,
  }),
  breakerOptions: z.array(breakerSchema.extend({ cost })).min(1),
  cableOptions: z
    .array(
      z.object({
        id: idSchema,
        material: z.enum(CONDUCTOR_MATERIALS),
        crossSection_mm2: positive,
        costPerCell: cost,
      }),
    )
    .min(1),
  /** The loads of this job (device data, class B). */
  loadOptions: z
    .array(
      z.object({
        id: idSchema,
        kind: z.enum(LOAD_KINDS),
        power_W: positive,
        /** The job's permitted voltage drop to this load, %. */
        maxVoltageDropPercent: positive.optional(),
        cost,
      }),
    )
    .min(1),
  /** The client's order: every item must be placed before power-on. */
  inventory: z
    .array(z.object({ optionId: idSchema, count: z.number().int().min(1).max(MAX_PARTS) }))
    .min(1),
  /** The store yard: exactly one store (around the board), walls and fences; corners inclusive. */
  structures: z
    .array(z.object({ id: idSchema, kind: z.enum(STRUCTURE_KINDS), from: cellSchema, to: cellSchema }))
    .max(MAX_PARTS * 2),
  /** Crates of stock, one per cell (game-only: what the player defends). */
  crates: z.array(cellSchema).max(60),
  /** Catalogue parts introduced by this level: each gets a card at level start. */
  newParts: z.array(idSchema).max(MAX_PARTS),
  junctionBox: z.object({ cost }),
  /** Game-only. */
  budget: cost,
  prediction: predictionSchema,
  /** The author's solution: proves the level can be solved within its own rules. */
  referenceDesign: designSchema,
  /**
   * Job-spec values a teacher still has to check (Q32). While any is open the
   * level is unreviewed: students only see it when the admin allows unapproved
   * drafts. The teacher deletes each item after checking it.
   */
  verify: z.array(z.string().min(1).max(300)).optional(),
  /** The night after the build (PD4); a level without one ends at the results screen. */
  night: nightSchema.optional(),
});
export type Level = z.infer<typeof levelSchema>;
export type LoadOption = Level["loadOptions"][number];
export type Structure = Level["structures"][number];

/** What a player gets: no answer key, no review notes. */
export type PlayableLevel = Omit<Level, "referenceDesign" | "verify">;

export function playableLevel(level: Level): PlayableLevel {
  const { referenceDesign: _design, verify: _verify, ...playable } = level;
  return playable;
}

/** A level with open review items (Q32). */
export const isUnreviewedLevel = (level: Pick<Level, "verify">) => (level.verify?.length ?? 0) > 0;

/*
 * Typo guards for job-spec values, not limits from a standard: a value
 * outside them is almost certainly a mistake in the file.
 */
/** Single-phase only until PD9. */
const NOMINAL_VOLTAGE_V = 230;
const MAX_LOOP_IMPEDANCE_OHM = 5;
const MAX_JOB_VOLTAGE_DROP_PERCENT = 10;

/**
 * Tiers 1-2 have no verified current-carrying capacity, so they never offer a
 * cross-section the level's loads could load above this current density: the
 * same conservative 2-4 A/mm² guard as the voltage-drop practice templates.
 */
const SAFE_CURRENT_DENSITY_A_PER_MM2 = 4;
/** From this tier on, sizing uses verified tables (§7.1, class C). */
const FIRST_TABLE_TIER = 3;
const TABLES_FROM_TIER_3: readonly RequiredTableKey[] = ["current-carrying-capacity", "mcb-trip-characteristics"];

export const sameCell = (a: Cell, b: Cell) => a[0] === b[0] && a[1] === b[1];
const cellKey = (cell: Cell) => `${cell[0]},${cell[1]}`;
const inGrid = (level: Pick<PlayableLevel, "grid">, cell: Cell) =>
  cell[0] < level.grid.width && cell[1] < level.grid.height;

/** A cell inside a rectangle of cells (a structure), corners inclusive. */
export const inArea = (area: { from: Cell; to: Cell }, cell: Cell) =>
  cell[0] >= area.from[0] && cell[0] <= area.to[0] && cell[1] >= area.from[1] && cell[1] <= area.to[1];

/** The cells a route walks through, waypoints included once. Assumes straight segments. */
export function routeCells(route: readonly Cell[]): Cell[] {
  const cells: Cell[] = [route[0]!];
  for (let i = 1; i < route.length; i++) {
    const [x0, y0] = route[i - 1]!;
    const [x1, y1] = route[i]!;
    const steps = Math.abs(x1 - x0) + Math.abs(y1 - y0);
    for (let s = 1; s <= steps; s++) {
      cells.push([x0 + Math.sign(x1 - x0) * s, y0 + Math.sign(y1 - y0) * s]);
    }
  }
  return cells;
}

/** Grid steps of a route. */
export const routeSteps = (route: readonly Cell[]) => routeCells(route).length - 1;
export const routeEnd = (route: readonly Cell[]) => route[route.length - 1]!;

/** A cable's length in metres: grid steps times the level's cell length. */
export const cableLength = (level: Pick<PlayableLevel, "grid">, cable: Pick<DesignCable, "route">) =>
  routeSteps(cable.route) * level.grid.cellLength_m;

// ---- design ------------------------------------------------------------------

/** What stands on a cell of the design. */
export type Node =
  | { kind: "board" }
  | { kind: "box"; box: DesignBox }
  | { kind: "load"; load: DesignLoad }
  | { kind: "empty" };

/** A cell a structure or a crate stands on: no load or box may go there (the board's cell excepted). */
export function blockedCell(level: Pick<PlayableLevel, "board" | "structures" | "crates">, cell: Cell): boolean {
  if (sameCell(cell, level.board.cell)) return false;
  return level.structures.some((structure) => inArea(structure, cell)) || level.crates.some((crate) => sameCell(crate, cell));
}

export function nodeAt(level: Pick<PlayableLevel, "board">, design: Design, cell: Cell): Node {
  if (sameCell(cell, level.board.cell)) return { kind: "board" };
  const box = design.boxes.find((item) => sameCell(item.cell, cell));
  if (box) return { kind: "box", box };
  const load = design.loads.find((item) => sameCell(item.cell, cell));
  if (load) return { kind: "load", load };
  return { kind: "empty" };
}

export type DesignIssueCode =
  | "duplicate-id"
  | "unknown-breaker-option"
  | "unknown-cable-option"
  | "unknown-load-option"
  | "unknown-circuit"
  | "board-full"
  | "inventory-exceeded"
  | "cell-off-grid"
  | "cell-taken"
  | "cell-blocked"
  | "route-not-straight"
  | "route-off-grid"
  | "route-wrong-start"
  | "route-wrong-end"
  | "board-cable-needs-circuit"
  | "fed-twice"
  | "feed-cycle"
  | "wire-invalid"
  | "over-budget";

/** Issues a live preview can still be solved with; they only block power-on. */
export const PREVIEW_ALLOWED: ReadonlySet<DesignIssueCode> = new Set(["over-budget", "wire-invalid"]);

export interface DesignIssue {
  code: DesignIssueCode;
  /** The part concerned (circuit, load, box, cable or option id). */
  id?: string;
}

/** Cables that touch a box: the one feeding it and the ones leaving it. */
export const cablesAtBox = (design: Design, box: DesignBox) =>
  design.cables.filter((cable) => sameCell(cable.route[0]!, box.cell) || sameCell(routeEnd(cable.route), box.cell));

/** Game-only cost of a design: breakers, loads, boxes, every grid step of cable. Connectors are free (Q39). */
export function designCost(level: PlayableLevel, design: Design): number {
  const price = <T extends { id: string; cost: number }>(options: readonly T[], id: string | undefined) =>
    options.find((option) => option.id === id)?.cost ?? 0;
  const breakers = design.circuits.reduce((sum, c) => sum + price(level.breakerOptions, c.breakerOptionId), 0);
  const loads = design.loads.reduce((sum, l) => sum + price(level.loadOptions, l.optionId), 0);
  const boxes = design.boxes.length * level.junctionBox.cost;
  const cables = design.cables.reduce((sum, cable) => {
    const option = level.cableOptions.find((o) => o.id === cable.cableOptionId);
    return sum + (option ? option.costPerCell * routeSteps(cable.route) : 0);
  }, 0);
  return breakers + loads + boxes + cables;
}

export function checkDesign(level: PlayableLevel, design: Design): DesignIssue[] {
  const issues: DesignIssue[] = [];
  const add = (code: DesignIssueCode, id?: string) => issues.push(id === undefined ? { code } : { code, id });

  const seen = new Set<string>([level.supply.mainBreaker.id]);
  for (const id of [
    ...design.circuits.map((c) => c.id),
    ...design.loads.map((l) => l.id),
    ...design.boxes.map((b) => b.id),
    ...design.cables.map((c) => c.id),
  ]) {
    if (seen.has(id)) add("duplicate-id", id);
    seen.add(id);
  }

  const circuitIds = new Set(design.circuits.map((c) => c.id));
  for (const circuit of design.circuits) {
    if (!level.breakerOptions.some((o) => o.id === circuit.breakerOptionId)) add("unknown-breaker-option", circuit.id);
  }
  if (design.circuits.length > level.board.slots) add("board-full");

  for (const load of design.loads) {
    if (!level.loadOptions.some((o) => o.id === load.optionId)) add("unknown-load-option", load.id);
  }
  for (const entry of level.inventory) {
    if (design.loads.filter((load) => load.optionId === entry.optionId).length > entry.count) {
      add("inventory-exceeded", entry.optionId);
    }
  }
  for (const load of design.loads) {
    if (!level.inventory.some((entry) => entry.optionId === load.optionId) && level.loadOptions.some((o) => o.id === load.optionId)) {
      add("inventory-exceeded", load.optionId);
    }
  }
  const taken = new Set<string>([cellKey(level.board.cell)]);
  for (const part of [...design.boxes, ...design.loads]) {
    if (!inGrid(level, part.cell)) add("cell-off-grid", part.id);
    else if (taken.has(cellKey(part.cell))) add("cell-taken", part.id);
    else if (blockedCell(level, part.cell)) add("cell-blocked", part.id);
    taken.add(cellKey(part.cell));
  }

  for (const cable of design.cables) {
    if (!level.cableOptions.some((o) => o.id === cable.cableOptionId)) add("unknown-cable-option", cable.id);

    const straight = cable.route.slice(1).every((point, i) => {
      const previous = cable.route[i]!;
      const dx = point[0] - previous[0];
      const dy = point[1] - previous[1];
      return (dx === 0) !== (dy === 0);
    });
    if (!straight) add("route-not-straight", cable.id);
    if (!cable.route.every((cell) => inGrid(level, cell))) add("route-off-grid", cable.id);

    const start = nodeAt(level, design, cable.route[0]!);
    if (start.kind !== "board" && start.kind !== "box") add("route-wrong-start", cable.id);
    const end = nodeAt(level, design, routeEnd(cable.route));
    if (end.kind !== "box" && end.kind !== "load") add("route-wrong-end", cable.id);

    if (start.kind === "board") {
      if (cable.circuitId === undefined) add("board-cable-needs-circuit", cable.id);
      else if (!circuitIds.has(cable.circuitId)) add("unknown-circuit", cable.id);
    }
  }

  for (const part of [...design.boxes, ...design.loads]) {
    if (design.cables.filter((cable) => sameCell(routeEnd(cable.route), part.cell)).length > 1) add("fed-twice", part.id);
  }

  // A loop: following the feeding cable back from a box never reaches the board.
  for (const box of design.boxes) {
    const visited = new Set<string>();
    let cell: Cell = box.cell;
    while (!sameCell(cell, level.board.cell)) {
      if (visited.has(cellKey(cell))) {
        add("feed-cycle", box.id);
        break;
      }
      visited.add(cellKey(cell));
      const feeding = design.cables.find((cable) => sameCell(routeEnd(cable.route), cell));
      if (!feeding) break;
      cell = feeding.route[0]!;
    }
  }

  // Wires belong to cables in the box, each wire in one connector at most.
  for (const box of design.boxes) {
    const here = new Set(cablesAtBox(design, box).map((cable) => cable.id));
    const wires = box.connectors.flatMap((connector) => connector.wires);
    const keys = wires.map((wire) => `${wire.cableId}.${wire.conductor}`);
    if (wires.some((wire) => !here.has(wire.cableId)) || new Set(keys).size !== keys.length) add("wire-invalid", box.id);
  }

  if (designCost(level, design) > level.budget) add("over-budget");
  return issues;
}

/** Breaker ids in the network are derived from the circuit id (design ids cannot contain ":"). */
export const circuitBreakerId = (circuitId: string) => `${circuitId}:mcb`;

/**
 * Turns a design into the solver's network: every circuit's cables from the
 * board, then on through junction boxes. A load is connected at the far end of
 * the run that ends on its cell; placed loads the board does not reach are
 * listed in `unconnectedLoadIds`. Throws if `checkDesign` reports an issue;
 * with `preview`, issues that only block power-on (budget, stale wires) are
 * allowed, so the live readout keeps working.
 */
export function buildNetwork(
  level: PlayableLevel,
  design: Design,
  options: { preview?: boolean } = {},
): { network: Network; unconnectedLoadIds: string[] } {
  const issues = checkDesign(level, design).filter((issue) => !(options.preview && PREVIEW_ALLOWED.has(issue.code)));
  if (issues.length > 0) throw new CalculationInputError(`design: ${issues.map((i) => i.code).join(", ")}`);

  const connected = new Set<string>();
  const toRun = (cable: DesignCable): CableRun => {
    const option = level.cableOptions.find((o) => o.id === cable.cableOptionId)!;
    const end = nodeAt(level, design, routeEnd(cable.route));
    const loads: CableRun["loads"] = [];
    if (end.kind === "load") {
      const loadOption = level.loadOptions.find((o) => o.id === end.load.optionId)!;
      connected.add(end.load.id);
      loads.push({
        id: end.load.id,
        power_W: loadOption.power_W,
        ...(loadOption.maxVoltageDropPercent !== undefined && { maxVoltageDropPercent: loadOption.maxVoltageDropPercent }),
      });
    }
    const next =
      end.kind === "box"
        ? design.cables.filter((c) => sameCell(c.route[0]!, end.box.cell)).map(toRun)
        : [];
    return {
      id: cable.id,
      length_m: cableLength(level, cable),
      crossSection_mm2: option.crossSection_mm2,
      resistivity_ohm_mm2_per_m: RESISTIVITY_AT_OPERATING_TEMPERATURE[option.material],
      loads,
      next,
    };
  };

  const network: Network = {
    supply: level.supply,
    circuits: design.circuits.map((circuit) => {
      const { cost: _cost, id: _id, ...device } = level.breakerOptions.find((o) => o.id === circuit.breakerOptionId)!;
      return {
        id: circuit.id,
        breaker: { id: circuitBreakerId(circuit.id), ...device },
        cables: design.cables
          .filter((c) => sameCell(c.route[0]!, level.board.cell) && c.circuitId === circuit.id)
          .map(toRun),
      };
    }),
  };
  return { network, unconnectedLoadIds: design.loads.filter((l) => !connected.has(l.id)).map((l) => l.id) };
}

export interface DesignReadiness {
  /**
   * Valid, within budget, every inventory item placed and connected: power-on
   * is allowed. Where the loads stand is the player's choice (Q38).
   */
  ready: boolean;
  issues: DesignIssue[];
  unconnectedLoadIds: string[];
  missingInventory: { optionId: string; missing: number }[];
}

export function designReadiness(level: PlayableLevel, design: Design): DesignReadiness {
  const issues = checkDesign(level, design);
  const missingInventory = level.inventory.flatMap((entry) => {
    const missing = entry.count - design.loads.filter((load) => load.optionId === entry.optionId).length;
    return missing > 0 ? [{ optionId: entry.optionId, missing }] : [];
  });
  const solvable = issues.every((issue) => PREVIEW_ALLOWED.has(issue.code));
  const unconnectedLoadIds = solvable
    ? buildNetwork(level, design, { preview: true }).unconnectedLoadIds
    : design.loads.map((load) => load.id);
  return {
    ready: issues.length === 0 && unconnectedLoadIds.length === 0 && missingInventory.length === 0,
    issues,
    unconnectedLoadIds,
    missingInventory,
  };
}

// ---- level -------------------------------------------------------------------

export type LevelIssueCode =
  | "duplicate-id"
  | "breaker-data"
  | "non-standard-cross-section"
  | "out-of-range"
  | "cell-off-grid"
  | "area-invalid"
  | "store-missing"
  | "board-outside-store"
  | "unknown-part"
  | "unknown-inventory-option"
  | "missing-required-table"
  | "unsafe-cable-option"
  | "unknown-prediction-target"
  | "prediction-target-ambiguous"
  | "prediction-topic-missing"
  | "reference-design-invalid"
  | "reference-design-fails"
  | "night-invalid";

export interface LevelIssue {
  code: LevelIssueCode;
  /** What the issue is about (an id, a field or a table key). */
  detail?: string;
}

/**
 * The rules of a level file beyond its schema. The reference design is only
 * solved when everything else is right, so its verdict is meaningful.
 */
export function checkLevel(level: Level): LevelIssue[] {
  const issues: LevelIssue[] = [];
  const add = (code: LevelIssueCode, detail?: string) =>
    issues.push(detail === undefined ? { code } : { code, detail });

  const ids = [
    level.supply.mainBreaker.id,
    ...level.breakerOptions.map((o) => o.id),
    ...level.cableOptions.map((o) => o.id),
    ...level.loadOptions.map((o) => o.id),
    ...level.structures.map((s) => s.id),
  ];
  ids.forEach((id, index) => {
    if (ids.indexOf(id) !== index) add("duplicate-id", id);
  });

  for (const device of [level.supply.mainBreaker, ...level.breakerOptions]) {
    if (device.overloadTripCurrent_A <= device.rating_A || device.instantTripCurrent_A <= device.overloadTripCurrent_A) {
      add("breaker-data", device.id);
    }
  }

  for (const option of level.cableOptions) {
    if (!(STANDARD_CROSS_SECTIONS_MM2 as readonly number[]).includes(option.crossSection_mm2)) {
      add("non-standard-cross-section", option.id);
    }
  }

  if (level.supply.nominalVoltage_V !== NOMINAL_VOLTAGE_V) add("out-of-range", "supply.nominalVoltage_V");
  if (level.supply.loopImpedance_ohm > MAX_LOOP_IMPEDANCE_OHM) add("out-of-range", "supply.loopImpedance_ohm");
  for (const option of level.loadOptions) {
    if (option.maxVoltageDropPercent !== undefined && option.maxVoltageDropPercent > MAX_JOB_VOLTAGE_DROP_PERCENT) {
      add("out-of-range", `${option.id}.maxVoltageDropPercent`);
    }
  }

  if (!inGrid(level, level.board.cell)) add("cell-off-grid", "board");
  for (const structure of level.structures) {
    if (!inGrid(level, structure.from) || !inGrid(level, structure.to)) add("cell-off-grid", structure.id);
    else if (structure.from[0] > structure.to[0] || structure.from[1] > structure.to[1]) add("area-invalid", structure.id);
  }
  level.crates.forEach((crate, index) => {
    if (!inGrid(level, crate)) add("cell-off-grid", `crate ${index + 1}`);
  });
  const stores = level.structures.filter((structure) => structure.kind === "store");
  if (stores.length !== 1) add("store-missing");
  else if (!inArea(stores[0]!, level.board.cell)) add("board-outside-store");
  for (const id of level.newParts) {
    const part = catalogPart(id);
    if (!part || part.unlockTier > level.tier) add("unknown-part", id);
  }

  for (const entry of level.inventory) {
    if (!level.loadOptions.some((o) => o.id === entry.optionId)) add("unknown-inventory-option", entry.optionId);
  }

  if (level.tier >= FIRST_TABLE_TIER) {
    for (const key of TABLES_FROM_TIER_3) {
      if (!level.requiresTables.includes(key)) add("missing-required-table", key);
    }
  } else {
    // Everything the client ordered, on one circuit: the most a cable could carry.
    const totalCurrent = level.inventory.reduce((sum, entry) => {
      const option = level.loadOptions.find((o) => o.id === entry.optionId);
      if (!option) return sum;
      const current = powerSinglePhase({ voltage_V: level.supply.nominalVoltage_V, powerFactor: 1, activePower_W: option.power_W })
        .result.current_A;
      return sum + entry.count * current;
    }, 0);
    for (const option of level.cableOptions) {
      if (totalCurrent / option.crossSection_mm2 > SAFE_CURRENT_DENSITY_A_PER_MM2) add("unsafe-cable-option", option.id);
    }
  }

  if ("optionId" in level.prediction) {
    const { optionId } = level.prediction;
    if (!level.loadOptions.some((o) => o.id === optionId)) add("unknown-prediction-target", optionId);
    else if (level.inventory.filter((e) => e.optionId === optionId).reduce((sum, e) => sum + e.count, 0) !== 1) {
      add("prediction-target-ambiguous", optionId);
    }
  }
  const topic = predictionTopic(level.prediction);
  if (!level.topics.includes(topic)) add("prediction-topic-missing", topic);

  if (level.night) {
    const { night } = level;
    night.waves.forEach((wave, index) => {
      if (wave.at_s >= night.duration_s) add("night-invalid", `wave ${index + 1} after dawn`);
      if (!night.zombies[wave.kind]) add("night-invalid", `no data for ${wave.kind}`);
    });
    if (night.zombies["cable-biter"] && night.zombies["cable-biter"].biteTime_s === undefined) {
      add("night-invalid", "cable-biter needs biteTime_s");
    }
  }

  if (issues.length > 0) return issues;

  const readiness = designReadiness(level, level.referenceDesign);
  if (readiness.issues.length > 0) {
    readiness.issues.forEach((issue) => add("reference-design-invalid", issue.id ? `${issue.code}: ${issue.id}` : issue.code));
    return issues;
  }
  readiness.missingInventory.forEach((entry) => add("reference-design-fails", `not placed: ${entry.optionId}`));
  readiness.unconnectedLoadIds.forEach((id) => add("reference-design-fails", `unconnected: ${id}`));
  const wiring = analyseWiring(level, level.referenceDesign);
  wiring.faults.forEach((fault) => add("reference-design-fails", `wiring: ${fault.boxId} ${fault.kind}`));
  wiring.nPeJoinedBoxIds.forEach((id) => add("reference-design-fails", `wiring: ${id} n-pe-joined`));
  for (const [id, load] of Object.entries(wiring.loads)) {
    if (load.issues.length > 0) add("reference-design-fails", `wiring: ${id} ${load.issues.join(", ")}`);
  }
  const solved = solveCircuit(buildNetwork(level, level.referenceDesign).network);
  for (const [id, load] of Object.entries(solved.loads)) {
    if (load.withinLimit === false) add("reference-design-fails", `voltage drop: ${id}`);
  }
  for (const [id, breaker] of Object.entries(solved.breakers)) {
    if (breaker.overload) add("reference-design-fails", `overload: ${id}`);
  }
  return issues;
}

/** A level is locked for students until every table it requires is verified (§7.1, class C). */
export function levelLockState(
  level: Pick<Level, "requiresTables">,
  listed: readonly ListedTableState[],
): { locked: boolean; unmet: string[] } {
  const unmet = unmetRequirements(requirementStates(level.requiresTables, listed)).map((state) => state.key);
  return { locked: unmet.length > 0, unmet };
}
