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

export const LOAD_KINDS = ["lamp", "turret"] as const;
export type LoadKind = (typeof LOAD_KINDS)[number];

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
    loadId: idSchema,
  }),
]);

const MAX_CIRCUITS = 8;
const MAX_CABLES = 30;
const MAX_WAYPOINTS = 20;

export const designSchema = z.object({
  circuits: z.array(z.object({ id: idSchema, breakerOptionId: idSchema })).max(MAX_CIRCUITS),
  cables: z
    .array(
      z.object({
        id: idSchema,
        /** A run fed from a circuit's breaker at the board, or from the far end of another run. */
        feed: z.union([z.object({ circuitId: idSchema }), z.object({ cableId: idSchema })]),
        cableOptionId: idSchema,
        /** Waypoints; consecutive points lie on one row or column. */
        route: z.array(cellSchema).min(2).max(MAX_WAYPOINTS),
      }),
    )
    .max(MAX_CABLES),
});
export type Design = z.infer<typeof designSchema>;
export type DesignCable = Design["cables"][number];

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
  board: cellSchema,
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
  loads: z
    .array(
      z.object({
        id: idSchema,
        kind: z.enum(LOAD_KINDS),
        power_W: positive,
        cell: cellSchema,
        /** The job's permitted voltage drop to this load, %. */
        maxVoltageDropPercent: positive.optional(),
      }),
    )
    .min(1),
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
});
export type Level = z.infer<typeof levelSchema>;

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

const sameCell = (a: Cell, b: Cell) => a[0] === b[0] && a[1] === b[1];
const cellKey = (cell: Cell) => `${cell[0]},${cell[1]}`;
const inGrid = (level: PlayableLevel, cell: Cell) => cell[0] < level.grid.width && cell[1] < level.grid.height;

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
const routeSteps = (route: readonly Cell[]) => routeCells(route).length - 1;
const routeEnd = (route: readonly Cell[]) => route[route.length - 1]!;

// ---- design ------------------------------------------------------------------

export type DesignIssueCode =
  | "duplicate-id"
  | "unknown-breaker-option"
  | "unknown-cable-option"
  | "unknown-circuit"
  | "unknown-feed"
  | "route-not-straight"
  | "route-off-grid"
  | "route-wrong-start"
  | "feed-cycle"
  | "load-fed-twice"
  | "over-budget";

export interface DesignIssue {
  code: DesignIssueCode;
  /** The circuit, cable or load concerned. */
  id?: string;
}

/** Game-only cost of a design: breakers plus every grid step of cable. Unknown options count 0. */
export function designCost(level: PlayableLevel, design: Design): number {
  const breakers = design.circuits.reduce(
    (sum, circuit) => sum + (level.breakerOptions.find((o) => o.id === circuit.breakerOptionId)?.cost ?? 0),
    0,
  );
  const cables = design.cables.reduce((sum, cable) => {
    const option = level.cableOptions.find((o) => o.id === cable.cableOptionId);
    return sum + (option ? option.costPerCell * routeSteps(cable.route) : 0);
  }, 0);
  return breakers + cables;
}

export function checkDesign(level: PlayableLevel, design: Design): DesignIssue[] {
  const issues: DesignIssue[] = [];
  const add = (code: DesignIssueCode, id?: string) => issues.push(id === undefined ? { code } : { code, id });

  const reserved = new Set([level.supply.mainBreaker.id, ...level.loads.map((load) => load.id)]);
  const seen = new Set<string>();
  for (const id of [...design.circuits.map((c) => c.id), ...design.cables.map((c) => c.id)]) {
    if (seen.has(id) || reserved.has(id)) add("duplicate-id", id);
    seen.add(id);
  }

  const circuitIds = new Set(design.circuits.map((c) => c.id));
  for (const circuit of design.circuits) {
    if (!level.breakerOptions.some((o) => o.id === circuit.breakerOptionId)) add("unknown-breaker-option", circuit.id);
  }

  const cables = new Map(design.cables.map((cable) => [cable.id, cable]));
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

    if ("circuitId" in cable.feed) {
      if (!circuitIds.has(cable.feed.circuitId)) add("unknown-circuit", cable.id);
      if (!sameCell(cable.route[0]!, level.board)) add("route-wrong-start", cable.id);
    } else {
      const parent = cables.get(cable.feed.cableId);
      if (!parent || parent.id === cable.id) add("unknown-feed", cable.id);
      else if (!sameCell(cable.route[0]!, routeEnd(parent.route))) add("route-wrong-start", cable.id);
    }
  }

  for (const cable of design.cables) {
    const visited = new Set<string>();
    let current: DesignCable | undefined = cable;
    while (current && "cableId" in current.feed) {
      if (visited.has(current.id)) {
        add("feed-cycle", cable.id);
        break;
      }
      visited.add(current.id);
      current = cables.get(current.feed.cableId);
    }
  }

  for (const load of level.loads) {
    const feeding = design.cables.filter((cable) => sameCell(routeEnd(cable.route), load.cell));
    if (feeding.length > 1) add("load-fed-twice", load.id);
  }

  if (designCost(level, design) > level.budget) add("over-budget");
  return issues;
}

/** Breaker ids in the network are derived from the circuit id (design ids cannot contain ":"). */
export const circuitBreakerId = (circuitId: string) => `${circuitId}:mcb`;

/**
 * Turns a valid design into the solver's network. Loads are connected at the
 * far end of the run that ends on their cell; loads no run ends at are listed
 * in `unconnectedLoadIds`. Throws if `checkDesign` reports any issue.
 */
export function buildNetwork(
  level: PlayableLevel,
  design: Design,
  options: { allowOverBudget?: boolean } = {},
): { network: Network; unconnectedLoadIds: string[] } {
  const issues = checkDesign(level, design).filter(
    (issue) => !(options.allowOverBudget && issue.code === "over-budget"),
  );
  if (issues.length > 0) throw new CalculationInputError(`design: ${issues.map((i) => i.code).join(", ")}`);

  const connected = new Set<string>();
  const toRun = (cable: DesignCable): CableRun => {
    const option = level.cableOptions.find((o) => o.id === cable.cableOptionId)!;
    const end = routeEnd(cable.route);
    const loads = level.loads
      .filter((load) => sameCell(load.cell, end))
      .map((load) => {
        connected.add(load.id);
        return {
          id: load.id,
          power_W: load.power_W,
          ...(load.maxVoltageDropPercent !== undefined && { maxVoltageDropPercent: load.maxVoltageDropPercent }),
        };
      });
    return {
      id: cable.id,
      length_m: routeSteps(cable.route) * level.grid.cellLength_m,
      crossSection_mm2: option.crossSection_mm2,
      resistivity_ohm_mm2_per_m: RESISTIVITY_AT_OPERATING_TEMPERATURE[option.material],
      loads,
      next: design.cables.filter((c) => "cableId" in c.feed && c.feed.cableId === cable.id).map(toRun),
    };
  };

  const network: Network = {
    supply: level.supply,
    circuits: design.circuits.map((circuit) => {
      const { cost: _cost, id: _id, ...device } = level.breakerOptions.find((o) => o.id === circuit.breakerOptionId)!;
      return {
        id: circuit.id,
        breaker: { id: circuitBreakerId(circuit.id), ...device },
        cables: design.cables.filter((c) => "circuitId" in c.feed && c.feed.circuitId === circuit.id).map(toRun),
      };
    }),
  };
  return { network, unconnectedLoadIds: level.loads.filter((l) => !connected.has(l.id)).map((l) => l.id) };
}

// ---- level -------------------------------------------------------------------

export type LevelIssueCode =
  | "duplicate-id"
  | "breaker-data"
  | "non-standard-cross-section"
  | "out-of-range"
  | "cell-off-grid"
  | "cell-taken"
  | "missing-required-table"
  | "unsafe-cable-option"
  | "unknown-prediction-target"
  | "prediction-topic-missing"
  | "reference-design-invalid"
  | "reference-design-fails";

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
    ...level.loads.map((l) => l.id),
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
  for (const load of level.loads) {
    if (load.maxVoltageDropPercent !== undefined && load.maxVoltageDropPercent > MAX_JOB_VOLTAGE_DROP_PERCENT) {
      add("out-of-range", `${load.id}.maxVoltageDropPercent`);
    }
  }

  const taken = new Set<string>();
  for (const [id, cell] of [["board", level.board] as const, ...level.loads.map((l) => [l.id, l.cell] as const)]) {
    if (!inGrid(level, cell)) add("cell-off-grid", id);
    else if (taken.has(cellKey(cell))) add("cell-taken", id);
    taken.add(cellKey(cell));
  }

  if (level.tier >= FIRST_TABLE_TIER) {
    for (const key of TABLES_FROM_TIER_3) {
      if (!level.requiresTables.includes(key)) add("missing-required-table", key);
    }
  } else {
    const totalCurrent = level.loads.reduce(
      (sum, load) =>
        sum +
        powerSinglePhase({ voltage_V: level.supply.nominalVoltage_V, powerFactor: 1, activePower_W: load.power_W })
          .result.current_A,
      0,
    );
    for (const option of level.cableOptions) {
      if (totalCurrent / option.crossSection_mm2 > SAFE_CURRENT_DENSITY_A_PER_MM2) add("unsafe-cable-option", option.id);
    }
  }

  if ("loadId" in level.prediction) {
    const { loadId } = level.prediction;
    if (!level.loads.some((load) => load.id === loadId)) add("unknown-prediction-target", loadId);
  }
  const topic = predictionTopic(level.prediction);
  if (!level.topics.includes(topic)) add("prediction-topic-missing", topic);

  if (issues.length > 0) return issues;

  const designIssues = checkDesign(level, level.referenceDesign);
  if (designIssues.length > 0) {
    designIssues.forEach((issue) => add("reference-design-invalid", issue.id ? `${issue.code}: ${issue.id}` : issue.code));
    return issues;
  }
  const { network, unconnectedLoadIds } = buildNetwork(level, level.referenceDesign);
  unconnectedLoadIds.forEach((id) => add("reference-design-fails", `unconnected: ${id}`));
  const solved = solveCircuit(network);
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
