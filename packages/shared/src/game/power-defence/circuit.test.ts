import { describe, expect, it } from "vitest";
import { solveCircuit, type Breaker, type CableRun, type Network } from "./circuit.js";
import { calculateVoltageDrop, CalculationInputError } from "../../calc/voltage-drop.js";
import { calculateShortCircuit } from "../../calc/p2-more.js";
import { RESISTIVITY_AT_OPERATING_TEMPERATURE } from "../../reference/conductors.js";

const copper = RESISTIVITY_AT_OPERATING_TEMPERATURE.copper;

/*
 * Device data in these tests is made up for the test (class B "job spec" in
 * docs/POWER_DEFENCE.md §7.1), not taken from a standard.
 */
const breaker = (id: string, overload: number, instant: number, rating = overload): Breaker => ({
  id,
  rating_A: rating,
  overloadTripCurrent_A: overload,
  instantTripCurrent_A: instant,
});

const cable = (
  id: string,
  length_m: number,
  crossSection_mm2: number,
  loads: CableRun["loads"] = [],
  next: CableRun[] = [],
  extra: Partial<CableRun> = {},
): CableRun => ({
  id,
  length_m,
  crossSection_mm2,
  resistivity_ohm_mm2_per_m: copper,
  loads,
  next,
  ...extra,
});

const network = (circuits: Network["circuits"], main = breaker("main", 40, 400)): Network => ({
  supply: { nominalVoltage_V: 230, loopImpedance_ohm: 0.5, mainBreaker: main },
  circuits,
});

/** One circuit, one cable, one load: the voltage-drop calculator's own example. */
const singleRun = (power_W: number, length_m = 25, crossSection_mm2 = 2.5) =>
  network([
    {
      id: "c1",
      breaker: breaker("b1", 20, 100),
      cables: [cable("k1", length_m, crossSection_mm2, [{ id: "lamp", power_W }])],
    },
  ]);

describe("solveCircuit: voltage drop", () => {
  it("matches the voltage-drop calculator's example: 16 A, 25 m, 2.5 mm² Cu -> 7.2 V", () => {
    // 3680 W / 230 V = 16 A; dU = 2 * 0.0225 * 25 / 2.5 * 16 = 7.2 V
    const s = solveCircuit(singleRun(3680));
    const load = s.loads["lamp"]!;

    expect(load.current_A).toBeCloseTo(16, 10);
    expect(load.voltageDrop_V).toBeCloseTo(7.2, 10);
    expect(load.voltage_V).toBeCloseTo(222.8, 10);
    expect(load.voltageDropPercent).toBeCloseTo((7.2 / 230) * 100, 10);
    expect(load.deliveredPower_W).toBeCloseTo(222.8 * 16, 8);
    expect(load.energised).toBe(true);
  });

  it("never contradicts the voltage-drop calculator (parity)", () => {
    for (const power_W of [100, 460, 1150, 2300, 3680]) {
      for (const length_m of [5, 18, 40]) {
        for (const crossSection_mm2 of [1.5, 2.5, 4, 6]) {
          const load = solveCircuit(singleRun(power_W, length_m, crossSection_mm2)).loads["lamp"]!;
          const calc = calculateVoltageDrop({
            current_A: power_W / 230,
            length_m,
            crossSection_mm2,
            resistivity_ohm_mm2_per_m: copper,
            nominalVoltage_V: 230,
            system: "single-phase",
          }).result;

          expect(load.voltageDrop_V).toBe(calc.voltageDrop_V);
          expect(load.voltageDropPercent).toBe(calc.voltageDropPercent);
        }
      }
    }
  });

  it("adds the drops along a chain; each run carries every load downstream of it", () => {
    // k1: 20 m, 2.5 mm², carries 2 A + 5 A = 7 A -> R = 0.18 ohm, dU = 2 * 0.18 * 7 = 2.52 V
    // k2: 10 m, 1.5 mm², carries 5 A        -> R = 0.15 ohm, dU = 2 * 0.15 * 5 = 1.5 V
    const s = solveCircuit(
      network([
        {
          id: "c1",
          breaker: breaker("b1", 20, 100),
          cables: [
            cable("k1", 20, 2.5, [{ id: "lamp", power_W: 460 }], [
              cable("k2", 10, 1.5, [{ id: "turret", power_W: 1150 }]),
            ]),
          ],
        },
      ]),
    );

    expect(s.cables["k1"]!.current_A).toBeCloseTo(7, 10);
    expect(s.cables["k1"]!.resistance_ohm).toBeCloseTo(0.18, 10);
    expect(s.cables["k1"]!.voltageDrop_V).toBeCloseTo(2.52, 10);
    expect(s.cables["k2"]!.voltageDrop_V).toBeCloseTo(1.5, 10);
    expect(s.loads["lamp"]!.voltageDrop_V).toBeCloseTo(2.52, 10);
    expect(s.loads["turret"]!.voltageDrop_V).toBeCloseTo(4.02, 10);
    expect(s.loads["turret"]!.voltage_V).toBeCloseTo(225.98, 10);
  });

  it("splits at a branch point: sibling runs only see their own loads", () => {
    const s = solveCircuit(
      network([
        {
          id: "c1",
          breaker: breaker("b1", 20, 100),
          cables: [
            cable("trunk", 10, 2.5, [], [
              cable("left", 10, 1.5, [{ id: "a", power_W: 230 }]),
              cable("right", 10, 1.5, [{ id: "b", power_W: 690 }]),
            ]),
          ],
        },
      ]),
    );

    expect(s.cables["trunk"]!.current_A).toBeCloseTo(4, 10);
    expect(s.cables["left"]!.current_A).toBeCloseTo(1, 10);
    expect(s.cables["right"]!.current_A).toBeCloseTo(3, 10);
    // trunk: 2 * 0.09 * 4 = 0.72 V; right: 2 * 0.15 * 3 = 0.9 V
    expect(s.loads["b"]!.voltageDrop_V).toBeCloseTo(1.62, 10);
  });

  it("treats a load drawing 0 W as switched off: no current, no drop, nothing delivered", () => {
    const s = solveCircuit(singleRun(0));
    const load = s.loads["lamp"]!;

    expect(load.current_A).toBe(0);
    expect(load.voltageDrop_V).toBe(0);
    expect(load.voltageDropPercent).toBe(0);
    expect(load.voltage_V).toBe(230);
    expect(load.deliveredPower_W).toBe(0);
    expect(s.cables["k1"]!.voltageDrop_V).toBe(0);
  });

  it("checks each load against its job's permitted drop when one is given", () => {
    const withLimit = (limit: number) =>
      network([
        {
          id: "c1",
          breaker: breaker("b1", 20, 100),
          cables: [cable("k1", 25, 2.5, [{ id: "lamp", power_W: 3680, maxVoltageDropPercent: limit }])],
        },
      ]);
    // 7.2 V of 230 V = 3.13 %
    expect(solveCircuit(withLimit(4)).loads["lamp"]!.withinLimit).toBe(true);
    expect(solveCircuit(withLimit(3)).loads["lamp"]!.withinLimit).toBe(false);
    expect(solveCircuit(singleRun(3680)).loads["lamp"]!.withinLimit).toBeUndefined();
  });
});

describe("solveCircuit: currents and overload", () => {
  const twoCircuits = (main = breaker("main", 40, 400)) =>
    network(
      [
        { id: "c1", breaker: breaker("b1", 10, 100), cables: [cable("k1", 10, 1.5, [{ id: "l1", power_W: 1840 }])] },
        { id: "c2", breaker: breaker("b2", 20, 100), cables: [cable("k2", 10, 2.5, [{ id: "l2", power_W: 2760 }])] },
      ],
      main,
    );

  it("sums the circuits into the main breaker's current", () => {
    const s = solveCircuit(twoCircuits());

    expect(s.circuits["c1"]!.current_A).toBeCloseTo(8, 10);
    expect(s.circuits["c2"]!.current_A).toBeCloseTo(12, 10);
    expect(s.totalCurrent_A).toBeCloseTo(20, 10);
    expect(s.breakers["b1"]!.current_A).toBeCloseTo(8, 10);
    expect(s.breakers["main"]!.current_A).toBeCloseTo(20, 10);
  });

  it("flags an overload when a breaker's current reaches its tripping current", () => {
    const s = solveCircuit(
      network([
        { id: "c1", breaker: breaker("b1", 8, 100), cables: [cable("k1", 10, 1.5, [{ id: "l1", power_W: 1840 }])] },
        { id: "c2", breaker: breaker("b2", 13, 100), cables: [cable("k2", 10, 2.5, [{ id: "l2", power_W: 2760 }])] },
      ]),
    );

    expect(s.breakers["b1"]!.overload).toBe(true); // 8 A >= 8 A
    expect(s.breakers["b2"]!.overload).toBe(false); // 12 A < 13 A
    expect(s.breakers["main"]!.overload).toBe(false);
  });

  it("flags the main breaker when total demand reaches its tripping current", () => {
    const s = solveCircuit(twoCircuits(breaker("main", 18, 400)));
    expect(s.breakers["main"]!.overload).toBe(true);
    expect(s.breakers["b1"]!.overload).toBe(false);
  });

  it("de-energises everything behind an open circuit breaker", () => {
    const s = solveCircuit(twoCircuits(), { openBreakers: ["b1"] });

    expect(s.breakers["b1"]!.closed).toBe(false);
    expect(s.loads["l1"]!.energised).toBe(false);
    expect(s.loads["l1"]!.voltage_V).toBe(0);
    expect(s.loads["l1"]!.current_A).toBe(0);
    expect(s.loads["l1"]!.deliveredPower_W).toBe(0);
    expect(s.circuits["c1"]!.current_A).toBe(0);
    expect(s.loads["l2"]!.energised).toBe(true);
    expect(s.totalCurrent_A).toBeCloseTo(12, 10);
  });

  it("de-energises the whole installation behind an open main breaker", () => {
    const s = solveCircuit(twoCircuits(), { openBreakers: ["main"] });

    expect(s.totalCurrent_A).toBe(0);
    expect(s.loads["l1"]!.energised).toBe(false);
    expect(s.loads["l2"]!.energised).toBe(false);
    expect(s.breakers["b2"]!.current_A).toBe(0);
  });
});

describe("solveCircuit: cable current-carrying capacity (only when Iz is given)", () => {
  const withIz = (iz1: number, iz2: number, rating = 16) =>
    network([
      {
        id: "c1",
        breaker: breaker("b1", rating, 100, rating),
        cables: [
          cable("k1", 10, 2.5, [{ id: "l1", power_W: 2300 }], [
            cable("k2", 10, 1.5, [{ id: "l2", power_W: 1150 }], [], { ampacity_A: iz2 }),
          ], { ampacity_A: iz1 }),
        ],
      },
    ]);

  it("flags a run whose current exceeds its Iz", () => {
    // k1 carries 15 A, k2 carries 5 A
    const s = solveCircuit(withIz(14, 20));
    expect(s.cables["k1"]!.overloaded).toBe(true);
    expect(s.cables["k2"]!.overloaded).toBe(false);
  });

  it("checks In <= Iz against the weakest run of the circuit", () => {
    expect(solveCircuit(withIz(24, 18, 16)).circuits["c1"]!.cableProtected).toBe(true);
    expect(solveCircuit(withIz(24, 15, 16)).circuits["c1"]!.cableProtected).toBe(false);
  });

  it("leaves both checks undefined when a run has no Iz", () => {
    const s = solveCircuit(singleRun(1000));
    expect(s.cables["k1"]!.overloaded).toBeUndefined();
    expect(s.circuits["c1"]!.cableProtected).toBeUndefined();
  });
});

describe("solveCircuit: short circuit at the end of a run", () => {
  // Z_s = 0.5 (at the board) + 2 * 0.0225 * 25 / 2.5 = 0.95 ohm -> I_k = 230 / 0.95 = 242.1 A
  const faulted = (circuitInstant: number, mainInstant: number) =>
    network(
      [{ id: "c1", breaker: breaker("b1", 16, circuitInstant), cables: [cable("k1", 25, 2.5, [{ id: "l1", power_W: 460 }])] }],
      breaker("main", 40, mainInstant),
    );

  it("computes the loop impedance and I_k with the short-circuit calculator", () => {
    const [fault] = solveCircuit(faulted(100, 400), { faults: [{ cableId: "k1" }] }).faults;
    const expected = calculateShortCircuit({ phaseVoltage_V: 230, loopImpedance_ohm: 0.95 }).result;

    expect(fault!.cableId).toBe("k1");
    expect(fault!.energised).toBe(true);
    expect(fault!.loopImpedance_ohm).toBeCloseTo(0.95, 10);
    expect(fault!.shortCircuitCurrent_A).toBeCloseTo(expected.shortCircuitCurrent_A, 10);
  });

  it("is selective when only the circuit breaker's instant threshold is reached", () => {
    const s = solveCircuit(faulted(100, 400), { faults: [{ cableId: "k1" }] });
    expect(s.faults[0]!.tripping).toEqual(["b1"]);
    expect(s.breakers["b1"]!.instantTrip).toBe(true);
    expect(s.breakers["main"]!.instantTrip).toBe(false);
  });

  it("darkens more when the main breaker's threshold is reached too", () => {
    const s = solveCircuit(faulted(100, 200), { faults: [{ cableId: "k1" }] });
    expect(s.faults[0]!.tripping).toEqual(["main", "b1"]);
    expect(s.breakers["main"]!.instantTrip).toBe(true);
  });

  it("reports an uncleared fault when no device's threshold is reached", () => {
    const s = solveCircuit(faulted(300, 400), { faults: [{ cableId: "k1" }] });
    expect(s.faults[0]!.tripping).toEqual([]);
    expect(s.breakers["b1"]!.instantTrip).toBe(false);
  });

  it("includes every upstream run in the loop", () => {
    const s = solveCircuit(
      network([
        {
          id: "c1",
          breaker: breaker("b1", 16, 100),
          cables: [cable("k1", 20, 2.5, [], [cable("k2", 10, 1.5, [{ id: "l", power_W: 230 }])])],
        },
      ]),
      { faults: [{ cableId: "k2" }] },
    );
    // 0.5 + 2 * 0.18 + 2 * 0.15 = 1.16 ohm
    expect(s.faults[0]!.loopImpedance_ohm).toBeCloseTo(1.16, 10);
  });

  it("places a fault part way along a run (a bitten cable): only that share of the run is in the loop", () => {
    const net = network([
      {
        id: "c1",
        breaker: breaker("b1", 16, 100),
        cables: [cable("k1", 20, 2.5, [], [cable("k2", 10, 1.5, [{ id: "l", power_W: 230 }])])],
      },
    ]);
    // 0.5 + 2 * 0.18 + 2 * 0.15 * 0.4 = 0.98 ohm
    expect(solveCircuit(net, { faults: [{ cableId: "k2", position: 0.4 }] }).faults[0]!.loopImpedance_ohm).toBeCloseTo(0.98, 10);
    // At the very start of k2 only the upstream run counts: 0.5 + 0.36
    expect(solveCircuit(net, { faults: [{ cableId: "k2", position: 0 }] }).faults[0]!.loopImpedance_ohm).toBeCloseTo(0.86, 10);
    expect(() => solveCircuit(net, { faults: [{ cableId: "k2", position: 1.5 }] })).toThrow();
  });

  it("carries no fault current behind an open breaker", () => {
    const s = solveCircuit(faulted(100, 400), { faults: [{ cableId: "k1" }], openBreakers: ["b1"] });
    expect(s.faults[0]!.energised).toBe(false);
    expect(s.faults[0]!.shortCircuitCurrent_A).toBe(0);
    expect(s.faults[0]!.tripping).toEqual([]);
  });
});

describe("solveCircuit: invalid networks", () => {
  it("rejects duplicate ids", () => {
    const bad = network([
      { id: "c1", breaker: breaker("b1", 16, 100), cables: [cable("k1", 10, 1.5, [{ id: "x", power_W: 100 }])] },
      { id: "c2", breaker: breaker("b2", 16, 100), cables: [cable("k1", 10, 1.5, [{ id: "y", power_W: 100 }])] },
    ]);
    expect(() => solveCircuit(bad)).toThrow(CalculationInputError);
  });

  it("rejects a non-positive cable length or cross-section", () => {
    expect(() => solveCircuit(singleRun(100, 0))).toThrow(CalculationInputError);
    expect(() => solveCircuit(singleRun(100, 10, -1))).toThrow(CalculationInputError);
  });

  it("rejects a negative load power", () => {
    expect(() => solveCircuit(singleRun(-5))).toThrow(CalculationInputError);
  });

  it("rejects a fault or open breaker that is not in the network", () => {
    expect(() => solveCircuit(singleRun(100), { faults: [{ cableId: "nope" }] })).toThrow(CalculationInputError);
    expect(() => solveCircuit(singleRun(100), { openBreakers: ["nope"] })).toThrow(CalculationInputError);
  });
});
