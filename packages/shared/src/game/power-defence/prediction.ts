import { CalculationInputError, phaseFactor } from "../../calc/voltage-drop.js";
import type { Unit } from "../../calc/types.js";
import { compareAnswer, DEFAULT_TOLERANCES, type Tolerance, type Verdict } from "../../practice/tolerance.js";
import type { Difficulty, TaskOutcome } from "../../practice/types.js";
import type { TopicId } from "../../syllabus/topics.js";
import { POWER_FACTOR, SYSTEM, solveCircuit, type CableRun, type CircuitSolutionSet, type Network } from "./circuit.js";
import { analyseWiring, type LoadWiringIssue, type WiringFaultKind } from "./wiring.js";
import {
  buildNetwork,
  circuitBreakerId,
  designReadiness,
  predictionTopic,
  type Design,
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

/** The value the level asks for, on this design. Throws unless the design is ready. */
export function expectedPrediction(level: PlayableLevel, design: Design): ExpectedPrediction {
  const readiness = designReadiness(level, design);
  if (!readiness.ready) {
    const reasons = [
      ...readiness.issues.map((issue) => issue.code),
      ...readiness.missingInventory.map((entry) => `not placed: ${entry.optionId}`),
      ...readiness.unconnectedLoadIds.map((id) => `unconnected: ${id}`),
    ];
    throw new CalculationInputError(`design not ready: ${reasons.join(", ")}`);
  }
  const { network } = buildNetwork(level, design);
  const solution = solveCircuit(network);
  const voltage = level.supply.nominalVoltage_V;

  const loadStep = (loadId: string): WorkedStep => {
    const placed = design.loads.find((item) => item.id === loadId)!;
    const option = level.loadOptions.find((item) => item.id === placed.optionId)!;
    return {
      kind: "load-current",
      formulaId: "current-single-phase",
      loadId,
      power_W: option.power_W,
      voltage_V: voltage,
      powerFactor: POWER_FACTOR,
      current_A: solution.loads[loadId]!.current_A,
    };
  };

  const { prediction } = level;
  const { unit, tolerance } = predictionFormat(prediction.quantity);
  const format = { unit, tolerance };
  if (prediction.quantity === "total-current") {
    const worked = design.loads.map((load) => loadStep(load.id));
    worked.push({
      kind: "current-sum",
      formulaId: "current-sum",
      currents: design.loads.map((load) => solution.loads[load.id]!.current_A),
      current_A: solution.totalCurrent_A,
    });
    return { value: solution.totalCurrent_A, ...format, worked, solution };
  }

  const loadId = predictionLoadId(level, design)!;
  if (prediction.quantity === "load-current") {
    return {
      value: solution.loads[loadId]!.current_A,
      ...format,
      worked: [loadStep(loadId)],
      solution,
    };
  }

  const path = pathTo(network, loadId);
  const order = design.loads.map((load) => load.id);
  const fedBy = (run: CableRun) => loadsBelow(run).sort((a, b) => order.indexOf(a) - order.indexOf(b));
  const worked: WorkedStep[] = fedBy(path[0]!).map(loadStep);
  const b = phaseFactor(SYSTEM);
  for (const run of path) {
    const solved = solution.cables[run.id]!;
    const loadIds = fedBy(run);
    worked.push(
      {
        kind: "run-current",
        formulaId: "current-sum",
        cableId: run.id,
        loadIds,
        currents: loadIds.map((id) => solution.loads[id]!.current_A),
        current_A: solved.current_A,
      },
      {
        kind: "run-resistance",
        formulaId: "conductor-resistance",
        cableId: run.id,
        resistivity_ohm_mm2_per_m: run.resistivity_ohm_mm2_per_m,
        length_m: run.length_m,
        crossSection_mm2: run.crossSection_mm2,
        resistance_ohm: solved.resistance_ohm,
      },
      {
        kind: "run-drop",
        formulaId: "voltage-drop",
        cableId: run.id,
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
      drops: path.map((run) => solution.cables[run.id]!.voltageDrop_V),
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

/** The placed load a load prediction is about: the one placed from the target option. */
export function predictionLoadId(level: Pick<PlayableLevel, "prediction">, design: Design): string | undefined {
  const { prediction } = level;
  if (!("optionId" in prediction)) return undefined;
  return design.loads.find((load) => load.optionId === prediction.optionId)?.id;
}

/** The runs from the board to a load, board first. */
function pathTo(network: Network, loadId: string): CableRun[] {
  const search = (runs: readonly CableRun[], trail: CableRun[]): CableRun[] | null => {
    for (const run of runs) {
      const here = [...trail, run];
      if (run.loads.some((load) => load.id === loadId)) return here;
      const found = search(run.next, here);
      if (found) return found;
    }
    return null;
  };
  for (const circuit of network.circuits) {
    const found = search(circuit.cables, []);
    if (found) return found;
  }
  throw new CalculationInputError(`load ${loadId} is not connected`);
}

/** The loads a run feeds (at its end and below it). */
function loadsBelow(run: CableRun): string[] {
  return [...run.loads.map((load) => load.id), ...run.next.flatMap(loadsBelow)];
}

export interface PowerOnFault {
  boxId: string;
  kind: WiringFaultKind;
  shortCircuitCurrent_A: number;
  /** Circuits whose breaker the fault current trips instantly; empty with `mainTripped` false: not cleared. */
  trippedCircuitIds: string[];
  mainTripped: boolean;
}

/** What the junction-box wiring does at power-on (Q39). */
export interface PowerOnWiring {
  faults: PowerOnFault[];
  nPeJoinedBoxIds: string[];
  loadIssues: { loadId: string; issues: LoadWiringIssue[] }[];
  /** Loads that stay dark: the wiring does not feed them, or a fault tripped their breaker. */
  darkLoadIds: string[];
}

/** What happens at power-on, before any night: shown next to the verdict. */
export interface PowerOnSummary {
  mainOverloaded: boolean;
  overloadedCircuitIds: string[];
  /** Loads beyond the job's permitted voltage drop. */
  loadsOverLimit: string[];
  /** Missing in runs stored before junction boxes were wired by hand. */
  wiring?: PowerOnWiring;
}

/** The same network with the loads the wiring does not feed switched off (they draw nothing). */
function withLoadsOff(network: Network, isFed: (loadId: string) => boolean): Network {
  const run = (cable: CableRun): CableRun => ({
    ...cable,
    loads: cable.loads.map((load) => (isFed(load.id) ? load : { ...load, power_W: 0 })),
    next: cable.next.map(run),
  });
  return { ...network, circuits: network.circuits.map((circuit) => ({ ...circuit, cables: circuit.cables.map(run) })) };
}

/**
 * Power-on with the wiring as built: faults are switched on first (the
 * breakers whose instant threshold they reach trip), then the circuit is
 * solved with those breakers open and only the loads the wiring feeds.
 */
export function powerOnSummary(level: PlayableLevel, design: Design): PowerOnSummary {
  const report = analyseWiring(level, design);
  const network = withLoadsOff(buildNetwork(level, design).network, (id) => report.loads[id]?.energised ?? false);
  const faulted = solveCircuit(network, { faults: report.faults.map((fault) => ({ cableId: fault.cableId })) });
  const tripped = [...new Set(faulted.faults.flatMap((fault) => fault.tripping))];
  const solved = solveCircuit(network, { openBreakers: tripped });

  const mainId = level.supply.mainBreaker.id;
  const faults = report.faults.map((fault, index): PowerOnFault => {
    const { shortCircuitCurrent_A, tripping } = faulted.faults[index]!;
    return {
      boxId: fault.boxId,
      kind: fault.kind,
      shortCircuitCurrent_A,
      trippedCircuitIds: design.circuits.filter((circuit) => tripping.includes(circuitBreakerId(circuit.id))).map((c) => c.id),
      mainTripped: tripping.includes(mainId),
    };
  });

  return {
    mainOverloaded: solved.breakers[mainId]?.overload ?? false,
    overloadedCircuitIds: design.circuits
      .filter((circuit) => solved.breakers[circuitBreakerId(circuit.id)]?.overload)
      .map((circuit) => circuit.id),
    loadsOverLimit: design.loads.filter((load) => solved.loads[load.id]?.withinLimit === false).map((load) => load.id),
    wiring: {
      faults,
      nPeJoinedBoxIds: report.nPeJoinedBoxIds,
      loadIssues: design.loads.flatMap((load) => {
        const issues = report.loads[load.id]?.issues ?? [];
        return issues.length > 0 ? [{ loadId: load.id, issues }] : [];
      }),
      darkLoadIds: design.loads
        .filter((load) => !(report.loads[load.id]?.energised && solved.loads[load.id]?.energised))
        .map((load) => load.id),
    },
  };
}

export interface PredictionResult {
  quantity: PredictionQuantity;
  /** For a load quantity: the load option asked about and where the player placed it. */
  optionId?: string;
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
    ...("optionId" in level.prediction && { optionId: level.prediction.optionId, loadId: predictionLoadId(level, design)! }),
    topicId: predictionTopic(level.prediction),
    answer,
    expected: expected.value,
    unit: expected.unit,
    tolerance: expected.tolerance,
    verdict,
    correct: verdict === "correct",
    worked: expected.worked,
    powerOn: powerOnSummary(level, design),
  };
}

// ---- progress (§7.3) ---------------------------------------------------------

export const predictionTaskRef = (levelId: string) => `power-defence.${levelId}.prediction`;

/** Difficulty of the practice attempt: the tier, capped at the practice scale. */
export const predictionDifficulty = (tier: number): Difficulty => Math.min(Math.max(tier, 1), 3) as Difficulty;

/** A wrong prediction is followed by the worked calculation, like a revealed solution. */
export const predictionOutcome = (correct: boolean): Exclude<TaskOutcome, "in_progress"> =>
  correct ? "unaided" : "solution_shown";
