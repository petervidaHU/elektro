import { describe, expect, it } from "vitest";
import type { powerDefence } from "@elektro/shared";
import {
  addCable,
  addCircuit,
  autoRoute,
  cableStarts,
  emptyDesign,
  feedAt,
  hiddenReadouts,
  loadName,
  loadSavedDesign,
  preview,
  saveDesign,
  removeCable,
  removeCircuit,
  setBreaker,
  setCableOption,
} from "./power-defence-build";

/* Device data made up for the test (job spec). */
const level: powerDefence.PlayableLevel = {
  id: "test",
  tier: 1,
  topics: ["ohms-law"],
  requiresTables: [],
  grid: { width: 8, height: 12, cellLength_m: 5 },
  board: [3, 11],
  supply: {
    nominalVoltage_V: 230,
    loopImpedance_ohm: 0.4,
    mainBreaker: { id: "main", rating_A: 25, overloadTripCurrent_A: 30, instantTripCurrent_A: 250 },
  },
  breakerOptions: [
    { id: "b10", rating_A: 10, overloadTripCurrent_A: 13, instantTripCurrent_A: 50, cost: 10 },
    { id: "b16", rating_A: 16, overloadTripCurrent_A: 20, instantTripCurrent_A: 80, cost: 12 },
  ],
  cableOptions: [
    { id: "cu-1.5", material: "copper", crossSection_mm2: 1.5, costPerCell: 1 },
    { id: "cu-2.5", material: "copper", crossSection_mm2: 2.5, costPerCell: 2 },
  ],
  loads: [
    { id: "lamp1", kind: "lamp", power_W: 230, cell: [1, 3] },
    { id: "turret1", kind: "turret", power_W: 690, cell: [6, 3], maxVoltageDropPercent: 3 },
  ],
  budget: 100,
  prediction: { quantity: "load-voltage-drop-percent", loadId: "turret1" },
};

/** Board -> (3,3) trunk, then branches to both loads. */
function built() {
  const added = addCircuit(emptyDesign(), "b10");
  const { circuitId } = added;
  let design = addCable(added.design, { feed: { circuitId }, cableOptionId: "cu-1.5", route: [[3, 11], [3, 3]] });
  design = addCable(design, { feed: { cableId: "k1" }, cableOptionId: "cu-1.5", route: [[3, 3], [1, 3]] });
  design = addCable(design, { feed: { cableId: "k1" }, cableOptionId: "cu-1.5", route: [[3, 3], [6, 3]] });
  return design;
}

describe("routes by two taps", () => {
  it("runs straight when the cells share a row or column", () => {
    expect(autoRoute([3, 11], [3, 3])).toEqual([[3, 11], [3, 3]]);
  });

  it("turns once, along the row first, otherwise", () => {
    expect(autoRoute([3, 11], [1, 3])).toEqual([[3, 11], [1, 11], [1, 3]]);
  });

  it("gives nothing for the same cell", () => {
    expect(autoRoute([3, 3], [3, 3])).toBeNull();
  });
});

describe("where a cable can start", () => {
  it("is the board, then also the end of every cable", () => {
    expect(cableStarts(level, emptyDesign())).toEqual([[3, 11]]);
    expect(cableStarts(level, built())).toEqual([[3, 11], [3, 3], [1, 3], [6, 3]]);
  });

  it("tells what feeds a start cell", () => {
    const design = built();
    expect(feedAt(level, design, [3, 11])).toEqual({ kind: "board" });
    expect(feedAt(level, design, [3, 3])).toEqual({ kind: "cable", cableId: "k1" });
    expect(feedAt(level, design, [0, 0])).toBeNull();
  });
});

describe("editing the design", () => {
  it("numbers new circuits and cables", () => {
    const design = built();
    expect(design.circuits).toEqual([{ id: "c1", breakerOptionId: "b10" }]);
    expect(design.cables.map((cable) => cable.id)).toEqual(["k1", "k2", "k3"]);
    expect(addCircuit(design, "b16").circuitId).toBe("c2");
  });

  it("never reuses an id after a removal", () => {
    const design = removeCable(built(), "k2");
    const next = addCable(design, { feed: { cableId: "k1" }, cableOptionId: "cu-1.5", route: [[3, 3], [1, 3]] });
    expect(next.cables.map((cable) => cable.id)).toEqual(["k1", "k3", "k4"]);
  });

  it("removes a cable with everything it feeds", () => {
    expect(removeCable(built(), "k1").cables).toEqual([]);
  });

  it("removes a circuit with its cables", () => {
    const design = removeCircuit(built(), "c1");
    expect(design.circuits).toEqual([]);
    expect(design.cables).toEqual([]);
  });

  it("changes a breaker or a cable size", () => {
    expect(setBreaker(built(), "c1", "b16").circuits[0]!.breakerOptionId).toBe("b16");
    expect(setCableOption(built(), "k1", "cu-2.5").cables[0]!.cableOptionId).toBe("cu-2.5");
  });
});

describe("live preview", () => {
  it("solves the design with the shared engine and counts the cost", () => {
    const result = preview(level, built());
    expect(result.cost).toBe(23);
    expect(result.issues).toEqual([]);
    expect(result.unconnectedLoadIds).toEqual([]);
    // trunk 40 m: 2 * 0.6 * 4 = 4.8 V; branch 15 m: 2 * 0.225 * 3 = 1.35 V
    expect(result.solution!.loads["turret1"]!.voltageDrop_V).toBeCloseTo(6.15, 10);
  });

  it("still solves an over-budget design, and says so", () => {
    const result = preview({ ...level, budget: 5 }, built());
    expect(result.issues.map((issue) => issue.code)).toEqual(["over-budget"]);
    expect(result.solution).not.toBeNull();
  });

  it("lists every load as unconnected for an empty design", () => {
    const result = preview(level, emptyDesign());
    expect(result.unconnectedLoadIds).toEqual(["lamp1", "turret1"]);
    expect(result.solution!.totalCurrent_A).toBe(0);
  });
});

describe("what the readout hides before the prediction", () => {
  it("hides the predicted load's drop and voltage", () => {
    expect(hiddenReadouts({ quantity: "load-voltage-drop-percent", loadId: "turret1" })).toEqual({
      totalCurrent: false,
      loadCurrent: [],
      loadDrop: ["turret1"],
    });
  });

  it("hides the load's current", () => {
    expect(hiddenReadouts({ quantity: "load-current", loadId: "lamp1" }).loadCurrent).toEqual(["lamp1"]);
  });

  it("hides the total and circuit currents", () => {
    expect(hiddenReadouts({ quantity: "total-current" }).totalCurrent).toBe(true);
  });
});

describe("loadName", () => {
  it("numbers loads within their kind", () => {
    expect(loadName(level, "lamp1")).toEqual({ kind: "lamp", n: 1 });
    expect(loadName(level, "ghost")).toBeNull();
  });
});

describe("saved design", () => {
  const memory = () => {
    const items = new Map<string, string>();
    return { getItem: (key: string) => items.get(key) ?? null, setItem: (key: string, value: string) => void items.set(key, value) };
  };

  it("round-trips a design per level", () => {
    const storage = memory();
    const design = addCircuit(emptyDesign(), "b10").design;
    saveDesign(storage, "test", design);
    expect(loadSavedDesign(storage, "test")).toEqual(design);
    expect(loadSavedDesign(storage, "other")).toBeNull();
  });

  it("ignores broken or foreign data", () => {
    const storage = memory();
    storage.setItem("power-defence:design:test", "{not json");
    expect(loadSavedDesign(storage, "test")).toBeNull();
    storage.setItem("power-defence:design:test", JSON.stringify({ circuits: "x" }));
    expect(loadSavedDesign(storage, "test")).toBeNull();
  });
});
