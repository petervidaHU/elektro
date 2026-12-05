import {
  CalculationInputError,
  conductorResistance,
  phaseFactor,
  voltageDropFromResistance,
  voltageDropPercentOf,
} from "../../calc/voltage-drop.js";
import { powerSinglePhase } from "../../calc/physics.js";
import { calculateShortCircuit } from "../../calc/p2-more.js";

/**
 * Power-defence radial circuit solver (docs/POWER_DEFENCE.md §7.2, PD1).
 *
 * Network: single-phase supply -> main breaker -> circuits (each with its own
 * breaker) -> a tree of cable runs -> loads at the far end of each run.
 *
 * The solver only composes the calculation engine's functions, so the game can
 * never contradict the calculators:
 * - load current          I = P / (U * cos phi)           `powerSinglePhase`
 * - run resistance        R = rho * L / S                 `conductorResistance`
 * - run voltage drop      dU = b * R * I * cos phi        `voltageDropFromResistance`
 * - drop in percent       dU% = dU / Un * 100             `voltageDropPercentOf`
 * - short-circuit current I_k = U0 / Z_s                  `calculateShortCircuit`
 *
 * Simplifications, stated so a level never teaches something false:
 * - Loads are resistive (cos phi = 1). Their current is taken at the nominal
 *   voltage, the way the training's voltage-drop calculation does it, so a run
 *   carries the arithmetic sum of the currents of every load downstream of it.
 * - The voltage at the board is the nominal voltage; the supply's own drop under
 *   load is not modelled (the calculators don't model it either).
 * - Delivered power is U_load * I with that current.
 * - Short circuit (line to neutral) on a run, at its far end or part way along:
 *   Z_s = Z_board + sum over the path of 2 * R_run (line and neutral, same
 *   cross-section), the faulted run counted up to the fault only. Resistances are added to the loop impedance measured at
 *   the board; cable reactance is neglected, as in the voltage-drop model.
 *
 * Every device threshold is an explicit input - from the level file (job spec)
 * or from verified reference tables - never a value assumed here.
 *
 * The solver is one snapshot: it reports which breakers *would* trip but does
 * not open them. The night simulation (PD4) applies trips, overload delays and
 * resets, and calls the solver again.
 */

/** Single-phase only for now (three-phase is PD9). */
export const SYSTEM = "single-phase";
/** Resistive loads only (see above). */
export const POWER_FACTOR = 1;

export interface Breaker {
  id: string;
  /** Rated current In, A. */
  rating_A: number;
  /** The current at or above which the device trips on overload (after a delay the sim decides), A. */
  overloadTripCurrent_A: number;
  /** The current at or above which the device trips instantly (short circuit), A. */
  instantTripCurrent_A: number;
}

export interface Load {
  id: string;
  /** Active power drawn right now, W. 0 means switched off. */
  power_W: number;
  /** The job's permitted voltage drop to this load, %, if the level sets one. */
  maxVoltageDropPercent?: number;
}

export interface CableRun {
  id: string;
  /** One-way route length, m. */
  length_m: number;
  crossSection_mm2: number;
  /** Explicit, as in `calculateVoltageDrop` (see reference/conductors.ts). */
  resistivity_ohm_mm2_per_m: number;
  /** Current-carrying capacity Iz, A, from verified reference data; omit when the level has none. */
  ampacity_A?: number;
  /** Loads connected at the far end of this run. */
  loads: Load[];
  /** Runs fed from the far end of this run. */
  next: CableRun[];
}

export interface Circuit {
  id: string;
  breaker: Breaker;
  /** Runs fed directly from the circuit's breaker. */
  cables: CableRun[];
}

export interface Supply {
  /** Nominal line-to-neutral voltage U0 = Un, V. */
  nominalVoltage_V: number;
  /** Loop impedance at the board (Z_s at the origin of the circuits), ohm. */
  loopImpedance_ohm: number;
  mainBreaker: Breaker;
}

export interface Network {
  supply: Supply;
  circuits: Circuit[];
}

/** A line-to-neutral short circuit on a run: at its far end, or part way along it. */
export interface Fault {
  cableId: string;
  /** Share of the run's length from its start to the fault, 0..1 (default 1: the far end). */
  position?: number;
}

export interface SolveState {
  /** Breakers that are open (tripped or switched off). */
  openBreakers?: readonly string[];
  faults?: readonly Fault[];
}

export interface BreakerSolution {
  closed: boolean;
  /** Load current through the device, A (fault current is reported per fault). */
  current_A: number;
  /** The load current has reached the overload tripping current. */
  overload: boolean;
  /** A fault current through the device has reached its instant tripping current. */
  instantTrip: boolean;
}

export interface CableSolution {
  current_A: number;
  /** Resistance of one conductor, ohm. */
  resistance_ohm: number;
  voltageDrop_V: number;
  /** I > Iz; undefined when the run has no Iz. */
  overloaded?: boolean;
}

export interface LoadSolution {
  energised: boolean;
  current_A: number;
  /** Voltage at the load, V. */
  voltage_V: number;
  /** Total drop from the board to the load, V. */
  voltageDrop_V: number;
  voltageDropPercent: number;
  deliveredPower_W: number;
  /** Within the job's permitted drop; undefined when the load has no limit. */
  withinLimit?: boolean;
}

export interface CircuitSolution {
  current_A: number;
  /** In <= Iz for every run of the circuit; undefined when a run has no Iz. */
  cableProtected?: boolean;
}

export interface FaultSolution {
  cableId: string;
  /** False when an open breaker isolates the fault. */
  energised: boolean;
  loopImpedance_ohm: number;
  shortCircuitCurrent_A: number;
  /** Breakers whose instant threshold the fault current reaches, upstream first. */
  tripping: string[];
}

export interface CircuitSolutionSet {
  totalCurrent_A: number;
  breakers: Record<string, BreakerSolution>;
  circuits: Record<string, CircuitSolution>;
  cables: Record<string, CableSolution>;
  loads: Record<string, LoadSolution>;
  faults: FaultSolution[];
}

function nonNegative(value: number, field: string): number {
  if (!Number.isFinite(value) || value < 0) throw new CalculationInputError(field);
  return value;
}

/** Every run of a circuit together with its parent chain, depth first. */
interface RunPath {
  run: CableRun;
  /** Runs from the breaker to this run, this run last. */
  path: CableRun[];
}

function walk(runs: readonly CableRun[], parents: CableRun[] = []): RunPath[] {
  return runs.flatMap((run) => {
    const path = [...parents, run];
    return [{ run, path }, ...walk(run.next, path)];
  });
}

function collectIds(network: Network): void {
  const seen = new Set<string>();
  const add = (id: string) => {
    if (seen.has(id)) throw new CalculationInputError(`duplicate id ${id}`);
    seen.add(id);
  };
  add(network.supply.mainBreaker.id);
  for (const circuit of network.circuits) {
    add(circuit.id);
    add(circuit.breaker.id);
    for (const { run } of walk(circuit.cables)) {
      add(run.id);
      run.loads.forEach((load) => add(load.id));
    }
  }
}

export function solveCircuit(network: Network, state: SolveState = {}): CircuitSolutionSet {
  collectIds(network);

  const { supply } = network;
  const un = supply.nominalVoltage_V;
  const b = phaseFactor(SYSTEM);
  const open = new Set(state.openBreakers ?? []);
  const breakerIds = new Set([supply.mainBreaker.id, ...network.circuits.map((c) => c.breaker.id)]);
  for (const id of open) {
    if (!breakerIds.has(id)) throw new CalculationInputError(`unknown breaker ${id}`);
  }
  const mainClosed = !open.has(supply.mainBreaker.id);

  const loadCurrent = (load: Load): number => {
    const power = nonNegative(load.power_W, "power_W");
    if (power === 0) return 0;
    return powerSinglePhase({ voltage_V: un, powerFactor: POWER_FACTOR, activePower_W: power }).result.current_A;
  };

  const solution: CircuitSolutionSet = {
    totalCurrent_A: 0,
    breakers: {},
    circuits: {},
    cables: {},
    loads: {},
    faults: [],
  };
  /** Where each run sits, for the fault calculation. */
  const runIndex = new Map<string, { circuit: Circuit; path: CableRun[] }>();

  for (const circuit of network.circuits) {
    const energised = mainClosed && !open.has(circuit.breaker.id);
    const runs = walk(circuit.cables);

    // Current of each run: every load at or below it (0 when de-energised).
    const runCurrent = (run: CableRun): number =>
      run.loads.reduce((sum, load) => sum + loadCurrent(load), 0) +
      run.next.reduce((sum, child) => sum + runCurrent(child), 0);

    const drops = new Map<string, number>();
    for (const { run, path } of runs) {
      runIndex.set(run.id, { circuit, path });
      const resistance = conductorResistance(run.resistivity_ohm_mm2_per_m, run.length_m, run.crossSection_mm2);
      const current = energised ? runCurrent(run) : 0;
      const drop = current > 0 ? voltageDropFromResistance(b, resistance, current, POWER_FACTOR) : 0;
      drops.set(run.id, drop);
      solution.cables[run.id] = {
        current_A: current,
        resistance_ohm: resistance,
        voltageDrop_V: drop,
        ...(run.ampacity_A !== undefined && { overloaded: current > run.ampacity_A }),
      };
    }

    for (const { run, path } of runs) {
      const pathDrop = path.reduce((sum, r) => sum + drops.get(r.id)!, 0);
      for (const load of run.loads) {
        const current = loadCurrent(load);
        if (!energised) {
          solution.loads[load.id] = {
            energised: false,
            current_A: 0,
            voltage_V: 0,
            voltageDrop_V: 0,
            voltageDropPercent: 0,
            deliveredPower_W: 0,
          };
          continue;
        }
        const voltage = un - pathDrop;
        const percent = pathDrop > 0 ? voltageDropPercentOf(pathDrop, un) : 0;
        solution.loads[load.id] = {
          energised: true,
          current_A: current,
          voltage_V: voltage,
          voltageDrop_V: pathDrop,
          voltageDropPercent: percent,
          deliveredPower_W: voltage * current,
          ...(load.maxVoltageDropPercent !== undefined && {
            withinLimit: percent <= load.maxVoltageDropPercent,
          }),
        };
      }
    }

    const circuitCurrent = circuit.cables.reduce((sum, run) => sum + solution.cables[run.id]!.current_A, 0);
    const ampacities = runs.map(({ run }) => run.ampacity_A);
    solution.circuits[circuit.id] = {
      current_A: circuitCurrent,
      ...(ampacities.length > 0 &&
        ampacities.every((iz) => iz !== undefined) && {
          cableProtected: ampacities.every((iz) => circuit.breaker.rating_A <= iz!),
        }),
    };
    solution.breakers[circuit.breaker.id] = {
      closed: !open.has(circuit.breaker.id),
      current_A: circuitCurrent,
      overload: circuitCurrent >= circuit.breaker.overloadTripCurrent_A,
      instantTrip: false,
    };
    solution.totalCurrent_A += circuitCurrent;
  }

  solution.breakers[supply.mainBreaker.id] = {
    closed: mainClosed,
    current_A: solution.totalCurrent_A,
    overload: solution.totalCurrent_A >= supply.mainBreaker.overloadTripCurrent_A,
    instantTrip: false,
  };

  for (const fault of state.faults ?? []) {
    const located = runIndex.get(fault.cableId);
    if (!located) throw new CalculationInputError(`unknown cable ${fault.cableId}`);
    const { circuit, path } = located;

    const position = fault.position ?? 1;
    if (!Number.isFinite(position) || position < 0 || position > 1) throw new CalculationInputError("position");

    // b = 2 for single-phase: the loop runs out on the line and back on the neutral.
    // The faulted run counts only up to the fault.
    const loopImpedance =
      supply.loopImpedance_ohm +
      path.reduce(
        (sum, run) => sum + b * solution.cables[run.id]!.resistance_ohm * (run.id === fault.cableId ? position : 1),
        0,
      );
    const energised = mainClosed && !open.has(circuit.breaker.id);
    const ik = energised
      ? calculateShortCircuit({ phaseVoltage_V: un, loopImpedance_ohm: loopImpedance }).result.shortCircuitCurrent_A
      : 0;

    // Upstream first. Every device whose instant threshold the fault reaches
    // trips; when the main breaker's is reached too, the fault is not selective.
    const tripping = energised
      ? [supply.mainBreaker, circuit.breaker]
          .filter(
            (device) =>
              calculateShortCircuit({
                phaseVoltage_V: un,
                loopImpedance_ohm: loopImpedance,
                tripCurrent_A: device.instantTripCurrent_A,
              }).result.tripReached,
          )
          .map((device) => device.id)
      : [];
    tripping.forEach((id) => (solution.breakers[id]!.instantTrip = true));

    solution.faults.push({
      cableId: fault.cableId,
      energised,
      loopImpedance_ohm: loopImpedance,
      shortCircuitCurrent_A: ik,
      tripping,
    });
  }

  return solution;
}
