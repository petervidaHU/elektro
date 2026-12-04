import { describe, expect, it } from "vitest";
import {
  checkPrediction,
  designReadiness,
  expectedPrediction,
  powerOnSummary,
  predictionDifficulty,
  predictionOutcome,
  predictionTaskRef,
} from "./prediction.js";
import { checkLevel, predictionTopic, type Design, type Level } from "./level.js";
import { CalculationInputError } from "../../calc/voltage-drop.js";
import { DEFAULT_TOLERANCES } from "../../practice/tolerance.js";

/*
 * Device data and limits here are made up for the tests (class B "job spec",
 * docs/POWER_DEFENCE.md §7.1). Cell length 5 m:
 *   k1 board -> junction: 8 cells = 40 m, k2 -> lamp1: 10 m, k3 -> turret1: 15 m.
 *   lamp1 230 W -> 1 A, turret1 690 W -> 3 A, total 4 A.
 *   k1: R = 0.0225 * 40 / 1.5 = 0.6 ohm, dU = 2 * 0.6 * 4 = 4.8 V
 *   k3: R = 0.0225 * 15 / 1.5 = 0.225 ohm, dU = 2 * 0.225 * 3 = 1.35 V
 *   turret1: dU = 6.15 V = 2.674 % of 230 V
 */
const design = (): Design => ({
  circuits: [{ id: "c1", breakerOptionId: "b10" }],
  cables: [
    { id: "k1", feed: { circuitId: "c1" }, cableOptionId: "cu-1.5", route: [[3, 11], [3, 3]] },
    { id: "k2", feed: { cableId: "k1" }, cableOptionId: "cu-1.5", route: [[3, 3], [1, 3]] },
    { id: "k3", feed: { cableId: "k1" }, cableOptionId: "cu-1.5", route: [[3, 3], [6, 3]] },
  ],
});

const level = (prediction: Level["prediction"] = { quantity: "total-current" }): Level => ({
  id: "test-level",
  tier: 1,
  topics: ["ohms-law", "power-and-energy", "voltage-drop"],
  requiresTables: [],
  grid: { width: 8, height: 12, cellLength_m: 5 },
  board: [3, 11],
  supply: {
    nominalVoltage_V: 230,
    loopImpedance_ohm: 0.4,
    mainBreaker: { id: "main", rating_A: 25, overloadTripCurrent_A: 30, instantTripCurrent_A: 250 },
  },
  breakerOptions: [{ id: "b10", rating_A: 10, overloadTripCurrent_A: 13, instantTripCurrent_A: 50, cost: 10 }],
  cableOptions: [{ id: "cu-1.5", material: "copper", crossSection_mm2: 1.5, costPerCell: 1 }],
  loads: [
    { id: "lamp1", kind: "lamp", power_W: 230, cell: [1, 3] },
    { id: "turret1", kind: "turret", power_W: 690, cell: [6, 3], maxVoltageDropPercent: 3 },
  ],
  budget: 100,
  prediction,
  referenceDesign: design(),
});

describe("designReadiness", () => {
  it("is ready when the design is valid, within budget and every load is connected", () => {
    expect(designReadiness(level(), design())).toEqual({ ready: true, issues: [], unconnectedLoadIds: [] });
  });

  it("is not ready with an unconnected load or over budget", () => {
    const partial = design();
    partial.cables = partial.cables.filter((cable) => cable.id !== "k2");
    expect(designReadiness(level(), partial)).toMatchObject({ ready: false, unconnectedLoadIds: ["lamp1"] });

    const poor = { ...level(), budget: 5 };
    const verdict = designReadiness(poor, design());
    expect(verdict.ready).toBe(false);
    expect(verdict.issues.map((issue) => issue.code)).toEqual(["over-budget"]);
  });
});

describe("expectedPrediction", () => {
  it("total current: every load's I = P / U, then their sum", () => {
    const expected = expectedPrediction(level(), design());
    expect(expected.value).toBeCloseTo(4, 10);
    expect(expected.unit).toBe("ampere");
    expect(expected.tolerance).toEqual(DEFAULT_TOLERANCES.final);
    expect(expected.worked).toEqual([
      { kind: "load-current", formulaId: "current-single-phase", loadId: "lamp1", power_W: 230, voltage_V: 230, powerFactor: 1, current_A: 1 },
      { kind: "load-current", formulaId: "current-single-phase", loadId: "turret1", power_W: 690, voltage_V: 230, powerFactor: 1, current_A: 3 },
      { kind: "current-sum", formulaId: "current-sum", currents: [1, 3], current_A: 4 },
    ]);
  });

  it("load current: I = P / U of that load", () => {
    const expected = expectedPrediction(level({ quantity: "load-current", loadId: "turret1" }), design());
    expect(expected.value).toBeCloseTo(3, 10);
    expect(expected.worked).toHaveLength(1);
    expect(expected.worked[0]).toMatchObject({ kind: "load-current", loadId: "turret1" });
  });

  it("load voltage drop: run by run from the board, the same numbers as the solver", () => {
    const expected = expectedPrediction(level({ quantity: "load-voltage-drop", loadId: "turret1" }), design());
    expect(expected.value).toBeCloseTo(6.15, 10);
    expect(expected.unit).toBe("volt");
    expect(expected.worked.map((step) => step.kind)).toEqual([
      "load-current",
      "load-current",
      "run-current",
      "run-resistance",
      "run-drop",
      "run-current",
      "run-resistance",
      "run-drop",
      "drop-sum",
    ]);
    const [, , trunkCurrent, trunkResistance, trunkDrop, branchCurrent, , branchDrop, sum] = expected.worked;
    expect(trunkCurrent).toMatchObject({ cableId: "k1", loadIds: ["lamp1", "turret1"], currents: [1, 3] });
    expect(trunkCurrent).toHaveProperty("current_A", 4);
    expect(trunkResistance).toMatchObject({ cableId: "k1", length_m: 40, crossSection_mm2: 1.5, resistivity_ohm_mm2_per_m: 0.0225 });
    expect((trunkResistance as { resistance_ohm: number }).resistance_ohm).toBeCloseTo(0.6, 10);
    expect(trunkDrop).toMatchObject({ cableId: "k1", phaseFactor: 2, powerFactor: 1 });
    expect((trunkDrop as { drop_V: number }).drop_V).toBeCloseTo(4.8, 10);
    expect(branchCurrent).toMatchObject({ cableId: "k3", loadIds: ["turret1"], current_A: 3 });
    expect((branchDrop as { drop_V: number }).drop_V).toBeCloseTo(1.35, 10);
    expect(sum).toMatchObject({ kind: "drop-sum", formulaId: "voltage-drop-sum" });
    expect((sum as { drop_V: number }).drop_V).toBeCloseTo(6.15, 10);
  });

  it("a single run needs no sum", () => {
    const expected = expectedPrediction(level({ quantity: "load-voltage-drop", loadId: "lamp1" }), {
      circuits: [{ id: "c1", breakerOptionId: "b10" }],
      cables: [
        { id: "k1", feed: { circuitId: "c1" }, cableOptionId: "cu-1.5", route: [[3, 11], [3, 3], [1, 3]] },
        { id: "k2", feed: { circuitId: "c1" }, cableOptionId: "cu-1.5", route: [[3, 11], [6, 11], [6, 3]] },
      ],
    });
    expect(expected.worked.map((step) => step.kind)).toEqual(["load-current", "run-current", "run-resistance", "run-drop"]);
  });

  it("load voltage drop in percent: dU% = dU / Un * 100, with the percent tolerance", () => {
    const expected = expectedPrediction(level({ quantity: "load-voltage-drop-percent", loadId: "turret1" }), design());
    expect(expected.value).toBeCloseTo((6.15 / 230) * 100, 10);
    expect(expected.unit).toBe("percent");
    expect(expected.tolerance).toEqual(DEFAULT_TOLERANCES.percent);
    expect(expected.worked.at(-1)).toMatchObject({ kind: "drop-percent", formulaId: "voltage-drop-percent", voltage_V: 230 });
  });

  it("refuses a design that is not ready", () => {
    const partial = design();
    partial.cables = partial.cables.filter((cable) => cable.id !== "k3");
    expect(() => expectedPrediction(level(), partial)).toThrow(CalculationInputError);
  });
});

describe("checkPrediction", () => {
  it("uses the practice tolerance: ±1 % correct, within 3 tolerances close", () => {
    expect(checkPrediction(level(), design(), 4.04)).toMatchObject({ verdict: "correct", correct: true, answer: 4.04 });
    expect(checkPrediction(level(), design(), 4.1)).toMatchObject({ verdict: "close", correct: false });
    expect(checkPrediction(level(), design(), 4.6)).toMatchObject({ verdict: "incorrect", correct: false });
  });

  it("a percent prediction is checked in percentage points", () => {
    const percent = level({ quantity: "load-voltage-drop-percent", loadId: "turret1" });
    expect(checkPrediction(percent, design(), 2.7).verdict).toBe("correct");
    expect(checkPrediction(percent, design(), 2.8).verdict).toBe("close");
  });

  it("carries what the results screen needs", () => {
    const result = checkPrediction(level({ quantity: "load-current", loadId: "turret1" }), design(), 3);
    expect(result).toMatchObject({
      quantity: "load-current",
      loadId: "turret1",
      topicId: "power-and-energy",
      unit: "ampere",
      powerOn: { mainOverloaded: false, overloadedCircuitIds: [], loadsOverLimit: [] },
    });
  });
});

describe("powerOnSummary", () => {
  it("lists overloaded breakers and loads beyond their permitted drop", () => {
    const heavy = level();
    heavy.loads[1]!.power_W = 2990; // 13 A + 1 A reaches the b10's 13 A tripping current
    const summary = powerOnSummary(heavy, design());
    expect(summary.overloadedCircuitIds).toEqual(["c1"]);
    expect(summary.mainOverloaded).toBe(false);
    expect(summary.loadsOverLimit).toEqual(["turret1"]);
  });
});

describe("progress", () => {
  it("each quantity belongs to one topic: currents to power, drops to voltage drop", () => {
    expect(predictionTopic({ quantity: "total-current" })).toBe("power-and-energy");
    expect(predictionTopic({ quantity: "load-current", loadId: "x" })).toBe("power-and-energy");
    expect(predictionTopic({ quantity: "load-voltage-drop", loadId: "x" })).toBe("voltage-drop");
    expect(predictionTopic({ quantity: "load-voltage-drop-percent", loadId: "x" })).toBe("voltage-drop");
  });

  it("a level must list the topic its prediction counts towards", () => {
    const narrow = { ...level({ quantity: "load-voltage-drop", loadId: "turret1" }), topics: ["ohms-law" as const] };
    expect(checkLevel(narrow).map((issue) => issue.code)).toContain("prediction-topic-missing");
  });

  it("is stored as a practice attempt: task ref, difficulty = tier capped at 3, outcome", () => {
    expect(predictionTaskRef("t1-first-light")).toBe("power-defence.t1-first-light.prediction");
    expect(predictionDifficulty(1)).toBe(1);
    expect(predictionDifficulty(5)).toBe(3);
    expect(predictionOutcome(true)).toBe("unaided");
    expect(predictionOutcome(false)).toBe("solution_shown");
  });
});
