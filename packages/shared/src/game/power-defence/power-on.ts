import { solveCircuit, type CableRun, type Network } from "./circuit.js";
import { analyseWiring, type LoadWiringIssue, type WiringFaultKind } from "./wiring.js";
import { buildNetwork, circuitBreakerId, type Design, type PlayableLevel } from "./level.js";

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

/** What happens at power-on, before any night: shown on the results screen. */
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
