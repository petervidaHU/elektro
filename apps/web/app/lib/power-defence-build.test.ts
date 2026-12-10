import { describe, expect, it } from "vitest";
import { powerDefence } from "@elektro/shared";
import {
  addCable,
  addCircuit,
  autoRoute,
  cableStarts,
  circuitOf,
  contentAt,
  destroyAt,
  emptyDesign,
  insertBox,
  loadName,
  loadSavedDesign,
  placeBox,
  placedLoads,
  placeLoad,
  preview,
  removeAt,
  removeCable,
  removeCircuit,
  saveDesign,
  setBreaker,
  setCableOption,
  joinWires,
  relayCable,
  unjoinWire,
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
  structures: [{ id: "store", kind: "store", from: [2, 10], to: [4, 11] }],
  crates: [[4, 10]],
  newParts: [],
  junctionBox: { cost: 2 },
  economy: { startBudget: 100, nightPay: 0, crateValue: 0, cleanBonus: 0, refundRate: 0.5 },
  nights: [],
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
  design = ok(placeBox(level, design, [3, 3]));
  design = addCable(design, { circuitId: added.circuitId, cableOptionId: "cu-1.5", route: [[3, 11], [3, 3]] });
  design = addCable(design, { cableOptionId: "cu-1.5", route: [[3, 3], [1, 3]] });
  design = addCable(design, { cableOptionId: "cu-1.5", route: [[3, 3], [6, 3]] });
  return design;
}

/** built(), with x1 wired straight through. */
function wired() {
  const design = built();
  design.boxes[0]!.connectors = powerDefence.straightThrough(["k1", "k2", "k3"]);
  return design;
}

const wire = (cableId: string, conductor: "L" | "N" | "PE") => ({ cableId, conductor });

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
    expect(design.boxes).toEqual([{ id: "x1", cell: [3, 3], connectors: [] }]);
    expect(design.cables.map((cable) => cable.id)).toEqual(["k1", "k2", "k3"]);
    expect(addCircuit(design, "b16").circuitId).toBe("c2");
  });

  it("refuses a taken cell", () => {
    expect(placeLoad(level, emptyDesign(), "lamp-230", [3, 11])).toEqual({ error: "cell-taken" });
    expect(placeBox(level, built(), [1, 3])).toEqual({ error: "cell-taken" });
  });

  it("refuses cells the store or a crate stands on", () => {
    expect(placeLoad(level, emptyDesign(), "lamp-230", [2, 10])).toEqual({ error: "cell-blocked" });
    expect(placeBox(level, emptyDesign(), [4, 10])).toEqual({ error: "cell-blocked" });
  });

  it("places any number of a load", () => {
    expect(ok(placeLoad(level, built(), "lamp-230", [0, 0])).loads).toHaveLength(3);
  });

  it("starts cables at the board and at junction boxes", () => {
    expect(cableStarts(level, emptyDesign())).toEqual([[3, 11]]);
    expect(cableStarts(level, built())).toEqual([[3, 11], [3, 3]]);
  });

});

describe("wiring a junction box wire by wire", () => {
  it("puts the picked wires into a new connector or an existing one", () => {
    let design = joinWires(built(), "x1", [wire("k1", "L"), wire("k2", "L")], "new");
    expect(design.boxes[0]!.connectors).toEqual([{ wires: [wire("k1", "L"), wire("k2", "L")] }]);
    design = joinWires(design, "x1", [wire("k3", "L")], 0);
    expect(design.boxes[0]!.connectors).toEqual([{ wires: [wire("k1", "L"), wire("k2", "L"), wire("k3", "L")] }]);
  });

  it("moves a wire that is already in another connector; an emptied connector disappears", () => {
    let design = joinWires(built(), "x1", [wire("k1", "L")], "new");
    design = joinWires(design, "x1", [wire("k1", "L"), wire("k2", "N")], "new");
    expect(design.boxes[0]!.connectors).toEqual([{ wires: [wire("k1", "L"), wire("k2", "N")] }]);
  });

  it("takes a wire out of its connector", () => {
    const design = unjoinWire(wired(), "x1", wire("k2", "PE"));
    expect(design.boxes[0]!.connectors[2]).toEqual({ wires: [wire("k1", "PE"), wire("k3", "PE")] });
    expect(unjoinWire(unjoinWire(unjoinWire(design, "x1", wire("k1", "PE")), "x1", wire("k3", "PE")), "x1", wire("k1", "L")).boxes[0]!.connectors).toHaveLength(2);
  });

  it("drops the wires of removed cables from every box", () => {
    const allWires = (design: powerDefence.Design) => design.boxes.flatMap((box) => box.connectors.flatMap((c) => c.wires.map((w) => w.cableId)));
    expect(allWires(removeCable(wired(), "k2"))).not.toContain("k2");
    expect(allWires(removeAt(level, wired(), [1, 3])!)).not.toContain("k2");
    expect(allWires(removeCircuit(wired(), "c1"))).not.toContain("k1");
    expect(powerDefence.checkDesign(level, removeCable(wired(), "k2"))).toEqual([]);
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
    // 10 + box 2 + 13 cells of 1,5 mm²; connectors are free
    expect(result.cost).toBe(25);
    expect(result.issues).toEqual([]);
    expect(result.unconnectedLoadIds).toEqual([]);
    // trunk 40 m: 2 * 0.6 * 4 = 4.8 V; branch 15 m: 2 * 0.225 * 3 = 1.35 V
    expect(result.solution!.loads["t1"]!.voltageDrop_V).toBeCloseTo(6.15, 10);
  });

  it("still solves an over-budget design or a box with a stale wire, and says so", () => {
    const poor = preview({ ...level, economy: { ...level.economy, startBudget: 5 } }, built());
    expect(poor.issues.map((issue) => issue.code)).toEqual(["over-budget"]);
    expect(poor.solution).not.toBeNull();

    const stale = built();
    stale.boxes[0]!.connectors = [{ wires: [wire("k9", "L")] }];
    const result = preview(level, stale);
    expect(result.issues.map((issue) => issue.code)).toEqual(["wire-invalid"]);
    expect(result.solution).not.toBeNull();
  });

  it("says which loads the wiring feeds, for the map's glow", () => {
    expect(preview(level, built()).fedLoadIds).toEqual([]);
    expect(preview(level, wired()).fedLoadIds).toEqual(["l1", "t1"]);
  });

  it("solves an empty design to nothing", () => {
    const result = preview(level, emptyDesign());
    expect(result.unconnectedLoadIds).toEqual([]);
    expect(result.solution!.totalCurrent_A).toBe(0);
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

describe("what is on a cell (investigate and destroy modes, Q45)", () => {
  it("names the part standing there before anything under it", () => {
    expect(contentAt(level, built(), [3, 11])).toEqual({ kind: "board" });
    expect(contentAt(level, built(), [3, 3])).toEqual({ kind: "box", boxId: "x1" });
    expect(contentAt(level, built(), [1, 3])).toEqual({ kind: "load", loadId: "l1" });
  });

  it("finds the cables passing through, also over a structure", () => {
    expect(contentAt(level, built(), [2, 3])).toEqual({ kind: "cables", cableIds: ["k2"] });
    // Inside the store, where k1 leaves the board.
    expect(contentAt(level, built(), [3, 10])).toEqual({ kind: "cables", cableIds: ["k1"] });
  });

  it("names crates and structures, and nothing on empty ground", () => {
    expect(contentAt(level, built(), [4, 10])).toEqual({ kind: "crate" });
    expect(contentAt(level, built(), [2, 10])).toEqual({ kind: "structure", structure: "store" });
    expect(contentAt(level, built(), [0, 0])).toBeNull();
  });
});

describe("destroy mode (Q45)", () => {
  it("removes a load or a box at once, with its cables", () => {
    expect(destroyAt(level, built(), [1, 3])).toEqual({ design: removeAt(level, built(), [1, 3]) });
    expect(destroyAt(level, built(), [3, 3])).toEqual({ design: removeAt(level, built(), [3, 3]) });
  });

  it("removes the one cable on a cell, and asks which when there are several", () => {
    expect(destroyAt(level, built(), [2, 3])).toEqual({ design: removeCable(built(), "k2") });
    const doubled = addCable(built(), { cableOptionId: "cu-1.5", route: [[3, 3], [0, 3]] });
    expect(destroyAt(level, doubled, [2, 3])).toEqual({ choose: true });
  });

  it("asks before taking a circuit out of the board", () => {
    expect(destroyAt(level, built(), [3, 11])).toEqual({ choose: true });
    expect(destroyAt(level, emptyDesign(), [3, 11])).toBeNull();
  });

  it("does nothing to the yard or to empty ground", () => {
    expect(destroyAt(level, built(), [4, 10])).toBeNull();
    expect(destroyAt(level, built(), [2, 10])).toBeNull();
    expect(destroyAt(level, built(), [0, 0])).toBeNull();
  });
});

describe("a junction box put into a cable (Q46)", () => {
  const split = () => ok(insertBox(level, wired(), "k1", [3, 6]));

  it("cuts the cable there; the circuit stays with the half at the board", () => {
    const design = split();
    expect(design.boxes[1]).toEqual({ id: "x2", cell: [3, 6], connectors: [] });
    expect(design.cables.find((cable) => cable.id === "k1")).toEqual({
      id: "k1", circuitId: "c1", cableOptionId: "cu-1.5", route: [[3, 11], [3, 6]],
    });
    expect(design.cables.at(-1)).toEqual({ id: "k4", cableOptionId: "cu-1.5", route: [[3, 6], [3, 3]] });
    expect(powerDefence.checkDesign(level, design)).toEqual([]);
  });

  it("moves the wires in the far box over to the far half", () => {
    const wires = split().boxes[0]!.connectors.flatMap((connector) => connector.wires.map((wire) => wire.cableId));
    expect(wires).toContain("k4");
    expect(wires).not.toContain("k1");
  });

  it("costs the box and no extra cable", () => {
    expect(powerDefence.designCost(level, split())).toBe(
      powerDefence.designCost(level, wired()) + level.junctionBox.cost,
    );
  });

  it("keeps the corners of a route that turns", () => {
    const bent = addCable(built(), { cableOptionId: "cu-2.5", route: [[3, 3], [3, 1], [6, 1]] });
    const routes = (cell: powerDefence.Cell) =>
      ok(insertBox(level, bent, "k4", cell)).cables.filter((cable) => ["k4", "k5"].includes(cable.id)).map((c) => c.route);
    expect(routes([5, 1])).toEqual([[[3, 3], [3, 1], [5, 1]], [[5, 1], [6, 1]]]);
    expect(routes([3, 1])).toEqual([[[3, 3], [3, 1]], [[3, 1], [6, 1]]]);
  });

  it("lets a branch start there", () => {
    let design = ok(placeLoad(level, split(), "lamp-230", [6, 6]));
    design = addCable(design, { cableOptionId: "cu-1.5", route: [[3, 6], [6, 6]] });
    expect(powerDefence.checkDesign(level, design)).toEqual([]);
    expect(preview(level, design).unconnectedLoadIds).toEqual([]);
  });

  it("is refused where no part may stand", () => {
    // Inside the store.
    expect(insertBox(level, built(), "k1", [3, 10])).toEqual({ error: "cell-blocked" });
  });
});

describe("relaying a damaged cable (PD10d)", () => {
  it("gives the cable a new id on the same route, in the same place, with its box wires", () => {
    const design = wired();
    const relaid = relayCable(design, "k2", ["k1", "k2", "k3"]);
    expect(relaid.cables.map((cable) => cable.id)).toEqual(["k1", "k4", "k3"]);
    expect(relaid.cables[1]).toEqual({ ...design.cables[1], id: "k4" });
    expect(relaid.boxes[0]!.connectors.flatMap((c) => c.wires).filter((w) => w.cableId === "k4")).toHaveLength(3);
    expect(relaid.boxes[0]!.connectors.flatMap((c) => c.wires).some((w) => w.cableId === "k2")).toBe(false);
  });

  it("never reuses an id of the owned design, even one removed today", () => {
    const design = wired();
    design.cables = design.cables.filter((cable) => cable.id !== "k3");
    expect(relayCable(design, "k2", ["k1", "k2", "k3", "k7"]).cables.map((cable) => cable.id)).toEqual(["k1", "k8"]);
  });

  it("the relaid cable no longer counts as damaged and is paid again", () => {
    const design = wired();
    const day = { owned: design, damagedCableIds: ["k2"] };
    const relaid = relayCable(design, "k2", design.cables.map((cable) => cable.id));
    expect(powerDefence.damagedCableIssues(day, design)).toHaveLength(1);
    expect(powerDefence.damagedCableIssues(day, relaid)).toEqual([]);
    const economy = { startBudget: 100, nightPay: 0, crateValue: 0, cleanBonus: 0, refundRate: 0.5 };
    // 2 steps of 1,5 mm² at 1 per step, no refund for the damaged one
    expect(powerDefence.dayCost(level, economy, day, relaid)).toMatchObject({ spent: 2, refund: 0 });
  });

  it("leaves an unknown cable alone", () => {
    expect(relayCable(wired(), "k9", [])).toEqual(wired());
  });
});
