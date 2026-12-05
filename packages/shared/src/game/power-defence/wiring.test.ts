import { describe, expect, it } from "vitest";
import { analyseWiring, straightThrough } from "./wiring.js";
import { powerOnSummary } from "./prediction.js";
import type { Connector, Design, Level } from "./level.js";

/*
 * Device data and limits here are made up for the tests (class B "job spec",
 * docs/POWER_DEFENCE.md §7.1). Cell length 5 m:
 *   k1 board (3,11) -> box x1 (3,3): 8 cells = 40 m, R = 0.0225 * 40 / 1.5 = 0.6 ohm
 *   k2 x1 -> lamp l1 (1,3), k3 x1 -> heat tower t1 (6,3)
 * A fault at x1 (the far end of k1): Z = 0.4 + 2 * 0.6 = 1.6 ohm,
 * I_k = 230 / 1.6 = 143.75 A: reaches the b10's 50 A, not the main's 250 A.
 */
const design = (connectors: Connector[] = straightThrough(["k1", "k2", "k3"])): Design => ({
  circuits: [{ id: "c1", breakerOptionId: "b10" }],
  loads: [
    { id: "l1", optionId: "lamp-230", cell: [1, 3] },
    { id: "t1", optionId: "heat-tower-690", cell: [6, 3] },
  ],
  boxes: [{ id: "x1", cell: [3, 3], connectors }],
  cables: [
    { id: "k1", circuitId: "c1", cableOptionId: "cu-1.5", route: [[3, 11], [3, 3]] },
    { id: "k2", cableOptionId: "cu-1.5", route: [[3, 3], [1, 3]] },
    { id: "k3", cableOptionId: "cu-1.5", route: [[3, 3], [6, 3]] },
  ],
});

const level = (): Level => ({
  id: "test-level",
  tier: 1,
  topics: ["ohms-law"],
  requiresTables: [],
  grid: { width: 8, height: 12, cellLength_m: 5 },
  board: { cell: [3, 11], slots: 2 },
  supply: {
    nominalVoltage_V: 230,
    loopImpedance_ohm: 0.4,
    mainBreaker: { id: "main", rating_A: 25, overloadTripCurrent_A: 30, instantTripCurrent_A: 250 },
  },
  breakerOptions: [{ id: "b10", rating_A: 10, overloadTripCurrent_A: 13, instantTripCurrent_A: 50, cost: 10 }],
  cableOptions: [{ id: "cu-1.5", material: "copper", crossSection_mm2: 1.5, costPerCell: 1 }],
  loadOptions: [
    { id: "lamp-230", kind: "lamp", power_W: 230, cost: 0 },
    { id: "heat-tower-690", kind: "heat-tower", power_W: 690, cost: 0 },
  ],
  inventory: [
    { optionId: "lamp-230", count: 1 },
    { optionId: "heat-tower-690", count: 1 },
  ],
  structures: [{ id: "store", kind: "store", from: [2, 10], to: [4, 11] }],
  crates: [],
  newParts: [],
  junctionBox: { cost: 2 },
  budget: 100,
  prediction: { quantity: "total-current" },
  referenceDesign: design(),
});

/** A connector from "k1.L k2.N ..." shorthand. */
const joined = (spec: string): Connector => ({
  wires: spec.split(" ").map((wire) => {
    const [cableId, conductor] = wire.split(".") as [string, "L" | "N" | "PE"];
    return { cableId, conductor };
  }),
});

const fine = { energised: true, issues: [] };

describe("analyseWiring", () => {
  it("wired straight through (L to L, N to N, PE to PE): every load works, nothing is wrong", () => {
    expect(analyseWiring(level(), design())).toEqual({
      faults: [],
      nPeJoinedBoxIds: [],
      loads: { l1: fine, t1: fine },
    });
  });

  it("an empty box passes nothing on: the loads behind it get no line", () => {
    const report = analyseWiring(level(), design([]));
    expect(report.loads).toEqual({
      l1: { energised: false, issues: ["no-line", "no-pe"] },
      t1: { energised: false, issues: ["no-line", "no-pe"] },
    });
    expect(report.faults).toEqual([]);
  });

  it("a missing PE leaves the load working but unprotected", () => {
    const report = analyseWiring(level(), design([joined("k1.L k2.L k3.L"), joined("k1.N k2.N k3.N")]));
    expect(report.loads.l1).toEqual({ energised: true, issues: ["no-pe"] });
  });

  it("a missing N: the load stays dark but live", () => {
    const report = analyseWiring(level(), design([joined("k1.L k2.L k3.L"), joined("k1.PE k2.PE k3.PE")]));
    expect(report.loads.l1).toEqual({ energised: false, issues: ["open-neutral"] });
  });

  it("swapped L and N: the load works, with reversed polarity", () => {
    const report = analyseWiring(
      level(),
      design([joined("k1.L k2.N k3.L"), joined("k1.N k2.L k3.N"), joined("k1.PE k2.PE k3.PE")]),
    );
    expect(report.loads).toEqual({ l1: { energised: true, issues: ["polarity"] }, t1: fine });
    expect(report.faults).toEqual([]);
  });

  it("returning through PE instead of N works, but is reported", () => {
    const report = analyseWiring(
      level(),
      design([joined("k1.L k2.L k3.L"), joined("k1.N k3.N"), joined("k1.PE k2.N k2.PE k3.PE")]),
    );
    expect(report.loads).toEqual({ l1: { energised: true, issues: ["pe-as-neutral"] }, t1: fine });
  });

  it("a protective conductor on L puts the casing live; on N it is not a protective conductor", () => {
    const live = analyseWiring(
      level(),
      design([joined("k1.L k2.L k3.L k3.PE"), joined("k1.N k2.N k3.N"), joined("k1.PE k2.PE")]),
    );
    expect(live.loads.t1).toEqual({ energised: true, issues: ["live-casing"] });
    const onN = analyseWiring(
      level(),
      design([joined("k1.L k2.L k3.L"), joined("k1.N k2.N k3.N k3.PE"), joined("k1.PE k2.PE")]),
    );
    expect(onN.loads.t1).toEqual({ energised: true, issues: ["pe-on-neutral"] });
  });

  it("L and N in one connector is a short circuit at the far end of the feeding cable", () => {
    const report = analyseWiring(level(), design([joined("k1.L k1.N k2.L k3.L"), joined("k1.PE k2.PE k3.PE")]));
    expect(report.faults).toEqual([{ boxId: "x1", cableId: "k1", kind: "short-circuit" }]);
  });

  it("L and PE in one connector is an earth fault; N and PE joined is reported on its own", () => {
    const earth = analyseWiring(level(), design([joined("k1.L k1.PE k2.L k3.L"), joined("k1.N k2.N k3.N")]));
    expect(earth.faults).toEqual([{ boxId: "x1", cableId: "k1", kind: "earth-fault" }]);
    expect(earth.nPeJoinedBoxIds).toEqual([]);

    const nPe = analyseWiring(level(), design([joined("k1.L k2.L k3.L"), joined("k1.N k1.PE k2.N k2.PE k3.N k3.PE")]));
    expect(nPe.faults).toEqual([]);
    expect(nPe.nPeJoinedBoxIds).toEqual(["x1"]);
    expect(nPe.loads.l1!.energised).toBe(true);
  });

  it("follows the wiring through a chain of boxes", () => {
    const chain = design(straightThrough(["k1", "k2", "k4"]));
    chain.loads[1]!.cell = [6, 1];
    chain.boxes.push({ id: "x2", cell: [3, 1], connectors: [] });
    chain.cables = [
      chain.cables[0]!,
      chain.cables[1]!,
      { id: "k4", cableOptionId: "cu-1.5", route: [[3, 3], [3, 1]] },
      { id: "k3", cableOptionId: "cu-1.5", route: [[3, 1], [6, 1]] },
    ];
    expect(analyseWiring(level(), chain).loads).toEqual({ l1: fine, t1: { energised: false, issues: ["no-line", "no-pe"] } });
    chain.boxes[1]!.connectors = straightThrough(["k4", "k3"]);
    expect(analyseWiring(level(), chain).loads).toEqual({ l1: fine, t1: fine });
  });
});

describe("powerOnSummary with wiring", () => {
  it("all well when wired straight through", () => {
    expect(powerOnSummary(level(), design()).wiring).toEqual({
      faults: [],
      nPeJoinedBoxIds: [],
      loadIssues: [],
      darkLoadIds: [],
    });
  });

  it("a short circuit trips the circuit's breaker instantly, and its loads go dark", () => {
    const { wiring } = powerOnSummary(level(), design([joined("k1.L k1.N k2.L k3.L"), joined("k1.PE k2.PE k3.PE")]));
    expect(wiring!.faults).toEqual([
      {
        boxId: "x1",
        kind: "short-circuit",
        shortCircuitCurrent_A: expect.closeTo(143.75, 6),
        trippedCircuitIds: ["c1"],
        mainTripped: false,
      },
    ]);
    expect(wiring!.darkLoadIds).toEqual(["l1", "t1"]);
  });

  it("a fault current below the instant trip current is not cleared: nothing trips", () => {
    const weak = level();
    weak.breakerOptions[0]!.instantTripCurrent_A = 200;
    const { wiring } = powerOnSummary(weak, design([joined("k1.L k1.PE k2.L k3.L"), joined("k1.N k2.N k3.N")]));
    expect(wiring!.faults).toMatchObject([{ kind: "earth-fault", trippedCircuitIds: [], mainTripped: false }]);
  });

  it("loads the wiring does not feed are dark and draw no current", () => {
    const summary = powerOnSummary(level(), design([joined("k1.L k2.L"), joined("k1.N k2.N"), joined("k1.PE k2.PE k3.PE")]));
    expect(summary.wiring!.darkLoadIds).toEqual(["t1"]);
    expect(summary.wiring!.loadIssues).toEqual([{ loadId: "t1", issues: ["no-line"] }]);
  });
});
