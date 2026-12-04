import { CalculationInputError, phaseFactor } from "../../calc/voltage-drop.js";
import type { Unit } from "../../calc/types.js";
import { RESISTIVITY_AT_OPERATING_TEMPERATURE } from "../../reference/conductors.js";
import { compareAnswer, DEFAULT_TOLERANCES, type Tolerance, type Verdict } from "../../practice/tolerance.js";
import type { Difficulty, TaskOutcome } from "../../practice/types.js";
import type { TopicId } from "../../syllabus/topics.js";
import { POWER_FACTOR, SYSTEM, solveCircuit, type CircuitSolutionSet } from "./circuit.js";
import {
  buildNetwork,
  checkDesign,
  circuitBreakerId,
  predictionTopic,
  routeCells,
  type Design,
  type DesignCable,
  type DesignIssue,
  type PlayableLevel,
  type PredictionQuantity,
} from "./level.js";

/**
 * The prediction before power-on (docs/POWER_DEFENCE.md §7.3, PD5): which
 * value the student predicts for their own design, the worked calculation
 * that reaches it, and the verdict with the practice tolerance rules. The
 * server runs this on the posted design; the client's verdict is never used.
 *
 * Every number of the worked calculation is taken from the solver, so the
 * results screen, the live readout and the calculators always agree.
 */

export interface DesignReadiness {
  /** Valid, within budget, every load connected: power-on is allowed. */
  ready: boolean;
  issues: DesignIssue[];
  unconnectedLoadIds: string[];
}

export function designReadiness(level: PlayableLevel, design: Design): DesignReadiness {
  const issues = checkDesign(level, design);
  if (issues.length > 0) return { ready: false, issues, unconnectedLoadIds: level.loads.map((load) => load.id) };
  const { unconnectedLoadIds } = buildNetwork(level, design);
  return { ready: unconnectedLoadIds.length === 0, issues, unconnectedLoadIds };
}

/** One line of the worked calculation; the UI names it and shows its formula. */
export type WorkedStep =
  | {
      kind: "load-current";
      formulaId: "current-single-phase";
      loadId: string;
      power_W: number;
      voltage_V: number;
      powerFactor: number;
      current_A: number;
    }
  | { kind: "current-sum"; formulaId: "current-sum"; currents: number[]; current_A: number }
  | {
      kind: "run-current";
      formulaId: "current-sum";
      cableId: string;
      /** The loads the run feeds, and their currents in the same order. */
      loadIds: string[];
      currents: number[];
      current_A: number;
    }
  | {
      kind: "run-resistance";
      formulaId: "conductor-resistance";
      cableId: string;
      resistivity_ohm_mm2_per_m: number;
      length_m: number;
      crossSection_mm2: number;
      resistance_ohm: number;
    }
  | {
      kind: "run-drop";
      formulaId: "voltage-drop";
      cableId: string;
      phaseFactor: number;
      resistance_ohm: number;
      current_A: number;
      powerFactor: number;
      drop_V: number;
    }
  | { kind: "drop-sum"; formulaId: "voltage-drop-sum"; drops: number[]; drop_V: number }
  | {
      kind: "drop-percent";
      formulaId: "voltage-drop-percent";
      drop_V: number;
      voltage_V: number;
      percent: number;
    };

export type PredictionUnit = Extract<Unit, "ampere" | "volt" | "percent">;

const UNIT: Record<PredictionQuantity, PredictionUnit> = {
  "total-current": "ampere",
  "load-current": "ampere",
  "load-voltage-drop": "volt",
  "load-voltage-drop-percent": "percent",
};

/** The unit and the accepted deviation, shown with the question before the answer. */
export function predictionFormat(quantity: PredictionQuantity): { unit: PredictionUnit; tolerance: Tolerance; kind: "final" | "percent" } {
  const unit = UNIT[quantity];
  const kind = unit === "percent" ? "percent" : "final";
  return { unit, tolerance: DEFAULT_TOLERANCES[kind], kind };
}

export interface ExpectedPrediction {
  value: number;
  unit: PredictionUnit;
  tolerance: Tolerance;
  worked: WorkedStep[];
  solution: CircuitSolutionSet;
}

const routeEnd = (route: readonly DesignCable["route"][number][]) => route[route.length - 1]!;
const sameCell = (a: readonly number[], b: readonly number[]) => a[0] === b[0] && a[1] === b[1];

/** The value the level asks for, on this design. Throws unless the design is ready. */
export function expectedPrediction(level: PlayableLevel, design: Design): ExpectedPrediction {
  const readiness = designReadiness(level, design);
  if (!readiness.ready) {
    const reasons = [...readiness.issues.map((issue) => issue.code), ...readiness.unconnectedLoadIds.map((id) => `unconnected: ${id}`)];
    throw new CalculationInputError(`design not ready: ${reasons.join(", ")}`);
  }
  const solution = solveCircuit(buildNetwork(level, design).network);
  const voltage = level.supply.nominalVoltage_V;

  const loadStep = (loadId: string): WorkedStep => {
    const load = level.loads.find((item) => item.id === loadId)!;
    return {
      kind: "load-current",
      formulaId: "current-single-phase",
      loadId,
      power_W: load.power_W,
      voltage_V: voltage,
      powerFactor: POWER_FACTOR,
      current_A: solution.loads[loadId]!.current_A,
    };
  };

  const { prediction } = level;
  const { unit, tolerance } = predictionFormat(prediction.quantity);
  const format = { unit, tolerance };
  if (prediction.quantity === "total-current") {
    const worked = level.loads.map((load) => loadStep(load.id));
    worked.push({
      kind: "current-sum",
      formulaId: "current-sum",
      currents: level.loads.map((load) => solution.loads[load.id]!.current_A),
      current_A: solution.totalCurrent_A,
    });
    return { value: solution.totalCurrent_A, ...format, worked, solution };
  }

  const { loadId } = prediction;
  if (prediction.quantity === "load-current") {
    return {
      value: solution.loads[loadId]!.current_A,
      ...format,
      worked: [loadStep(loadId)],
      solution,
    };
  }

  const path = pathTo(level, design, loadId);
  const fedBy = (cable: DesignCable) => loadsBelow(level, design, cable);
  const worked: WorkedStep[] = fedBy(path[0]!).map(loadStep);
  const b = phaseFactor(SYSTEM);
  for (const cable of path) {
    const option = level.cableOptions.find((item) => item.id === cable.cableOptionId)!;
    const solved = solution.cables[cable.id]!;
    const loadIds = fedBy(cable);
    worked.push(
      {
        kind: "run-current",
        formulaId: "current-sum",
        cableId: cable.id,
        loadIds,
        currents: loadIds.map((id) => solution.loads[id]!.current_A),
        current_A: solved.current_A,
      },
      {
        kind: "run-resistance",
        formulaId: "conductor-resistance",
        cableId: cable.id,
        resistivity_ohm_mm2_per_m: RESISTIVITY_AT_OPERATING_TEMPERATURE[option.material],
        length_m: (routeCells(cable.route).length - 1) * level.grid.cellLength_m,
        crossSection_mm2: option.crossSection_mm2,
        resistance_ohm: solved.resistance_ohm,
      },
      {
        kind: "run-drop",
        formulaId: "voltage-drop",
        cableId: cable.id,
        phaseFactor: b,
        resistance_ohm: solved.resistance_ohm,
        current_A: solved.current_A,
        powerFactor: POWER_FACTOR,
        drop_V: solved.voltageDrop_V,
      },
    );
  }
  const load = solution.loads[loadId]!;
  if (path.length > 1) {
    worked.push({
      kind: "drop-sum",
      formulaId: "voltage-drop-sum",
      drops: path.map((cable) => solution.cables[cable.id]!.voltageDrop_V),
      drop_V: load.voltageDrop_V,
    });
  }

  if (prediction.quantity === "load-voltage-drop") {
    return { value: load.voltageDrop_V, ...format, worked, solution };
  }
  worked.push({
    kind: "drop-percent",
    formulaId: "voltage-drop-percent",
    drop_V: load.voltageDrop_V,
    voltage_V: voltage,
    percent: load.voltageDropPercent,
  });
  return { value: load.voltageDropPercent, ...format, worked, solution };
}

/** The runs from the board to a load, board first. */
function pathTo(level: PlayableLevel, design: Design, loadId: string): DesignCable[] {
  const load = level.loads.find((item) => item.id === loadId)!;
  const path: DesignCable[] = [];
  let cable = design.cables.find((item) => sameCell(routeEnd(item.route), load.cell));
  while (cable) {
    path.unshift(cable);
    const feed = cable.feed;
    cable = "cableId" in feed ? design.cables.find((item) => item.id === feed.cableId) : undefined;
  }
  return path;
}

/** The loads a run feeds (at its end and below it), in level order. */
function loadsBelow(level: PlayableLevel, design: Design, top: DesignCable): string[] {
  const ends: (readonly number[])[] = [];
  const visit = (cable: DesignCable) => {
    ends.push(routeEnd(cable.route));
    design.cables.filter((item) => "cableId" in item.feed && item.feed.cableId === cable.id).forEach(visit);
  };
  visit(top);
  return level.loads.filter((load) => ends.some((cell) => sameCell(cell, load.cell))).map((load) => load.id);
}

/** What happens at power-on, before any night: shown next to the verdict. */
export interface PowerOnSummary {
  mainOverloaded: boolean;
  overloadedCircuitIds: string[];
  /** Loads beyond the job's permitted voltage drop. */
  loadsOverLimit: string[];
}

export function powerOnSummary(level: PlayableLevel, design: Design, solution?: CircuitSolutionSet): PowerOnSummary {
  const solved = solution ?? solveCircuit(buildNetwork(level, design).network);
  return {
    mainOverloaded: solved.breakers[level.supply.mainBreaker.id]?.overload ?? false,
    overloadedCircuitIds: design.circuits
      .filter((circuit) => solved.breakers[circuitBreakerId(circuit.id)]?.overload)
      .map((circuit) => circuit.id),
    loadsOverLimit: level.loads.filter((load) => solved.loads[load.id]?.withinLimit === false).map((load) => load.id),
  };
}

export interface PredictionResult {
  quantity: PredictionQuantity;
  loadId?: string;
  topicId: TopicId;
  answer: number;
  expected: number;
  unit: PredictionUnit;
  tolerance: Tolerance;
  verdict: Verdict;
  correct: boolean;
  worked: WorkedStep[];
  powerOn: PowerOnSummary;
}

/** The server's verdict on a prediction. Throws unless the design is ready. */
export function checkPrediction(level: PlayableLevel, design: Design, answer: number): PredictionResult {
  const expected = expectedPrediction(level, design);
  const verdict = compareAnswer(expected.value, answer, expected.tolerance);
  return {
    quantity: level.prediction.quantity,
    ...("loadId" in level.prediction && { loadId: level.prediction.loadId }),
    topicId: predictionTopic(level.prediction),
    answer,
    expected: expected.value,
    unit: expected.unit,
    tolerance: expected.tolerance,
    verdict,
    correct: verdict === "correct",
    worked: expected.worked,
    powerOn: powerOnSummary(level, design, expected.solution),
  };
}

// ---- progress (§7.3) ---------------------------------------------------------

export const predictionTaskRef = (levelId: string) => `power-defence.${levelId}.prediction`;

/** Difficulty of the practice attempt: the tier, capped at the practice scale. */
export const predictionDifficulty = (tier: number): Difficulty => Math.min(Math.max(tier, 1), 3) as Difficulty;

/** A wrong prediction is followed by the worked calculation, like a revealed solution. */
export const predictionOutcome = (correct: boolean): Exclude<TaskOutcome, "in_progress"> =>
  correct ? "unaided" : "solution_shown";
