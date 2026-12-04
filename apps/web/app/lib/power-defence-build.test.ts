import { describe, expect, it } from "vitest";
import type { powerDefence } from "@elektro/shared";
import {
  addCable,
  addCircuit,
  autoRoute,
  cableStarts,
  circuitOf,
  emptyDesign,
  hiddenReadouts,
  loadName,
  loadSavedDesign,
  placeBox,
  placedLoads,
  placeLoad,
  preview,
  remainingInventory,
  removeAt,
  removeCable,
  removeCircuit,
  saveDesign,
  setBreaker,
  setCableOption,
  setConnector,
} from "./power-defence-build";

/* Device data and prices made up for the test (job spec). */
const level: powerDefence.PlayableLevel = {
  id: "test",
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
  breakerOptions: [
    { id: "b10", rating_A: 10, overloadTripCurrent_A: 13, instantTripCurrent_A: 50, cost: 10 },
    { id: "b16", rating_A: 16, overloadTripCurrent_A: 20, instantTripCurrent_A: 80, cost: 12 },
  ],
  cableOptions: [
    { id: "cu-1.5", material: "copper", crossSection_mm2: 1.5, costPerCell: 1 },
    { id: "cu-2.5", material: "copper", crossSection_mm2: 2.5, costPerCell: 2 },
  ],
  loadOptions: [
    { id: "lamp-230", kind: "lamp", power_W: 230, cost: 0 },
    { id: "heat-tower-690", kind: "heat-tower", power_W: 690, maxVoltageDropPercent: 3, cost: 0 },
  ],
  inventory: [
    { optionId: "lamp-230", count: 1 },
    { optionId: "heat-tower-690", count: 1 },
  ],
  zones: [],
  structures: [{ id: "store", kind: "store", from: [2, 10], to: [4, 11] }],
  crates: [[4, 10]],
  newParts: [],
  junctionBox: { cost: 2 },
  connectorOptions: [
    { id: "wago-3", ports: 3, cost: 1 },
    { id: "wago-5", ports: 5, cost: 2 },
  ],
  budget: 100,
  prediction: { quantity: "load-voltage-drop-percent", optionId: "heat-tower-690" },
};

function ok(result: { design: powerDefence.Design } | { error: string }): powerDefence.Design {
  if ("error" in result) throw new Error(result.error);
  return result.design;
}

/** Board -> junction box (3,3) -> lamp (1,3) and turret (6,3). */
function built() {
  const added = addCircuit(emptyDesign(), "b10");
  let design = ok(placeLoad(level, added.design, "lamp-230", [1, 3]));
  design = ok(placeLoad(level, design, "heat-tower-690", [6, 3]));
  design = ok(placeBox(level, design, [3, 3], "wago-3"));
  design = addCable(design, { circuitId: added.circuitId, cableOptionId: "cu-1.5", route: [[3, 11], [3, 3]] });
  design = addCable(design, { cableOptionId: "cu-1.5", route: [[3, 3], [1, 3]] });
  design = addCable(design, { cableOptionId: "cu-1.5", route: [[3, 3], [6, 3]] });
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

describe("placing parts from the library", () => {
  it("places loads and boxes on free cells, numbering them per kind", () => {
    const design = built();
    expect(design.loads.map((load) => load.id)).toEqual(["l1", "t1"]);
    expect(design.boxes).toEqual([{ id: "x1", cell: [3, 3], connectorOptionId: "wago-3" }]);
    expect(design.cables.map((cable) => cable.id)).toEqual(["k1", "k2", "k3"]);
    expect(addCircuit(design, "b16").circuitId).toBe("c2");
  });

  it("refuses a taken cell and an empty inventory", () => {
    expect(placeLoad(level, emptyDesign(), "lamp-230", [3, 11])).toEqual({ error: "cell-taken" });
    expect(placeLoad(level, built(), "lamp-230", [0, 0])).toEqual({ error: "inventory-empty" });
    expect(placeBox(level, built(), [1, 3], "wago-3")).toEqual({ error: "cell-taken" });
  });

  it("refuses cells the store or a crate stands on", () => {
    expect(placeLoad(level, emptyDesign(), "lamp-230", [2, 10])).toEqual({ error: "cell-blocked" });
    expect(placeBox(level, emptyDesign(), [4, 10], "wago-3")).toEqual({ error: "cell-blocked" });
  });

  it("counts what is left of the inventory", () => {
    expect(remainingInventory(level, emptyDesign())).toEqual([
      { optionId: "lamp-230", left: 1 },
      { optionId: "heat-tower-690", left: 1 },
    ]);
    expect(remainingInventory(level, built()).every((entry) => entry.left === 0)).toBe(true);
  });

  it("starts cables at the board and at junction boxes", () => {
    expect(cableStarts(level, emptyDesign())).toEqual([[3, 11]]);
    expect(cableStarts(level, built())).toEqual([[3, 11], [3, 3]]);
  });

  it("swaps a box's connectors", () => {
    expect(setConnector(built(), "x1", "wago-5").boxes[0]!.connectorOptionId).toBe("wago-5");
  });
});

describe("editing the design", () => {
  it("never reuses an id after a removal", () => {
    const design = removeCable(built(), "k2");
    const next = addCable(design, { cableOptionId: "cu-1.5", route: [[3, 3], [1, 3]] });
    expect(next.cables.map((cable) => cable.id)).toEqual(["k1", "k3", "k4"]);
  });

  it("deletes what stands on a cell, with the cables at it", () => {
    const withoutBox = removeAt(level, built(), [3, 3])!;
    expect(withoutBox.boxes).toEqual([]);
    expect(withoutBox.cables).toEqual([]);

    const withoutLamp = removeAt(level, built(), [1, 3])!;
    expect(withoutLamp.loads.map((load) => load.id)).toEqual(["t1"]);
    expect(withoutLamp.cables.map((cable) => cable.id)).toEqual(["k1", "k3"]);

    expect(removeAt(level, built(), [0, 0])).toBeNull();
    expect(removeAt(level, built(), [3, 11])).toBeNull();
  });

  it("removes a circuit with the cables it feeds from the board", () => {
    const design = removeCircuit(built(), "c1");
    expect(design.circuits).toEqual([]);
    expect(design.cables.map((cable) => cable.id)).toEqual(["k2", "k3"]);
  });

  it("knows a cable's circuit through the junction boxes", () => {
    expect(circuitOf(level, built(), "k3")).toBe("c1");
  });

  it("changes a breaker or a cable size", () => {
    expect(setBreaker(built(), "c1", "b16").circuits[0]!.breakerOptionId).toBe("b16");
    expect(setCableOption(built(), "k1", "cu-2.5").cables[0]!.cableOptionId).toBe("cu-2.5");
  });
});

describe("live preview", () => {
  it("solves the design with the shared engine and counts the cost", () => {
    const result = preview(level, built());
    // 10 + box 2 + 3 * 1 + 13 cells of 1,5 mm²
    expect(result.cost).toBe(28);
    expect(result.issues).toEqual([]);
    expect(result.unconnectedLoadIds).toEqual([]);
    // trunk 40 m: 2 * 0.6 * 4 = 4.8 V; branch 15 m: 2 * 0.225 * 3 = 1.35 V
    expect(result.solution!.loads["t1"]!.voltageDrop_V).toBeCloseTo(6.15, 10);
  });

  it("still solves an over-budget design or a box without connectors, and says so", () => {
    const poor = preview({ ...level, budget: 5 }, built());
    expect(poor.issues.map((issue) => issue.code)).toEqual(["over-budget"]);
    expect(poor.solution).not.toBeNull();

    const bare = built();
    delete bare.boxes[0]!.connectorOptionId;
    const result = preview(level, bare);
    expect(result.issues.map((issue) => issue.code)).toEqual(["box-no-connector"]);
    expect(result.solution).not.toBeNull();
  });

  it("solves an empty design to nothing", () => {
    const result = preview(level, emptyDesign());
    expect(result.unconnectedLoadIds).toEqual([]);
    expect(result.solution!.totalCurrent_A).toBe(0);
  });
});

describe("what the readout hides before the prediction", () => {
  it("hides the predicted load's drop once it is placed", () => {
    expect(hiddenReadouts(level, built())).toEqual({ totalCurrent: false, loadCurrent: [], loadDrop: ["t1"] });
    expect(hiddenReadouts(level, emptyDesign()).loadDrop).toEqual([]);
  });

  it("hides the load's current", () => {
    const current = { ...level, prediction: { quantity: "load-current" as const, optionId: "lamp-230" } };
    expect(hiddenReadouts(current, built()).loadCurrent).toEqual(["l1"]);
  });

  it("hides the total and circuit currents", () => {
    const total = { ...level, prediction: { quantity: "total-current" as const } };
    expect(hiddenReadouts(total, built()).totalCurrent).toBe(true);
  });
});

describe("load names", () => {
  it("numbers placed loads within their kind", () => {
    const loads = placedLoads(level, built());
    expect(loads).toEqual([
      { id: "l1", kind: "lamp" },
      { id: "t1", kind: "heat-tower" },
    ]);
    expect(loadName(loads, "t1")).toEqual({ kind: "heat-tower", n: 1 });
    expect(loadName(loads, "ghost")).toBeNull();
  });
});

describe("saved design", () => {
  const memory = () => {
    const items = new Map<string, string>();
    return { getItem: (key: string) => items.get(key) ?? null, setItem: (key: string, value: string) => void items.set(key, value) };
  };

  it("round-trips a design per level", () => {
    const storage = memory();
    const design = built();
    saveDesign(storage, "test", design);
    expect(loadSavedDesign(storage, "test")).toEqual(design);
    expect(loadSavedDesign(storage, "other")).toBeNull();
  });

  it("ignores broken or foreign data, including the old format", () => {
    const storage = memory();
    storage.setItem("power-defence:design:test", "{not json");
    expect(loadSavedDesign(storage, "test")).toBeNull();
    storage.setItem("power-defence:design:test", JSON.stringify({ circuits: [], cables: [] }));
    expect(loadSavedDesign(storage, "test")).toBeNull();
  });
});
