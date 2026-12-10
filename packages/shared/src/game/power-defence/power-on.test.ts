import { describe, expect, it } from "vitest";
import { powerOnSummary } from "./power-on.js";
import type { Design, Level } from "./level.js";
import { straightThrough } from "./wiring.js";

/*
 * Device data and limits here are made up for the tests (class B "job spec",
 * docs/POWER_DEFENCE.md §7.1). Cell length 5 m:
 *   k1 board -> junction: 8 cells = 40 m, k2 -> l1: 10 m, k3 -> t1: 15 m.
 *   l1 230 W -> 1 A, t1 690 W -> 3 A, total 4 A.
 *   k1: R = 0.0225 * 40 / 1.5 = 0.6 ohm, dU = 2 * 0.6 * 4 = 4.8 V
 *   k3: R = 0.0225 * 15 / 1.5 = 0.225 ohm, dU = 2 * 0.225 * 3 = 1.35 V
 *   t1: dU = 6.15 V = 2.674 % of 230 V
 */
const design = (): Design => ({
  circuits: [{ id: "c1", breakerOptionId: "b10" }],
  loads: [
    { id: "l1", optionId: "lamp-230", cell: [1, 3] },
    { id: "t1", optionId: "heat-tower-690", cell: [6, 3] },
  ],
  boxes: [{ id: "x1", cell: [3, 3], connectors: straightThrough(["k1", "k2", "k3"]) }],
  cables: [
    { id: "k1", circuitId: "c1", cableOptionId: "cu-1.5", route: [[3, 11], [3, 3]] },
    { id: "k2", cableOptionId: "cu-1.5", route: [[3, 3], [1, 3]] },
    { id: "k3", cableOptionId: "cu-1.5", route: [[3, 3], [6, 3]] },
  ],
});

const level = (): Level => ({
  id: "test-level",
  tier: 1,
  topics: ["ohms-law", "power-and-energy", "voltage-drop"],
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
    { id: "heat-tower-690", kind: "heat-tower", power_W: 690, maxVoltageDropPercent: 3, cost: 0 },
  ],
  structures: [{ id: "store", kind: "store", from: [2, 10], to: [4, 11] }],
  crates: [[4, 10]],
  newParts: [],
  junctionBox: { cost: 2 },
  economy: { startBudget: 100, nightPay: 0, crateValue: 0, cleanBonus: 0, refundRate: 0.5 },
  referenceCampaign: [design()],
  nights: [],
});

describe("powerOnSummary", () => {
  it("lists overloaded breakers and loads beyond their permitted drop", () => {
    const heavy = level();
    heavy.loadOptions[1]!.power_W = 2990; // 13 A + 1 A reaches the b10's 13 A tripping current
    const summary = powerOnSummary(heavy, design());
    expect(summary.overloadedCircuitIds).toEqual(["c1"]);
    expect(summary.mainOverloaded).toBe(false);
    expect(summary.loadsOverLimit).toEqual(["t1"]);
  });
});
