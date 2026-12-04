import { describe, expect, it } from "vitest";
import {
  buildNetwork,
  checkDesign,
  checkLevel,
  designCost,
  isUnreviewedLevel,
  levelLockState,
  playableLevel,
  levelSchema,
  routeCells,
  type Design,
  type Level,
} from "./level.js";
import { solveCircuit } from "./circuit.js";
import { REQUIRED_TABLES } from "../../reference/required.js";

/*
 * Device data and limits here are made up for the tests (class B "job spec",
 * docs/POWER_DEFENCE.md §7.1), not values from a standard.
 */
const design = (): Design => ({
  circuits: [{ id: "c1", breakerOptionId: "b10" }],
  cables: [
    { id: "k1", feed: { circuitId: "c1" }, cableOptionId: "cu-1.5", route: [[3, 11], [3, 3]] },
    { id: "k2", feed: { cableId: "k1" }, cableOptionId: "cu-1.5", route: [[3, 3], [1, 3]] },
    { id: "k3", feed: { cableId: "k1" }, cableOptionId: "cu-1.5", route: [[3, 3], [6, 3]] },
  ],
});

const level = (): Level => ({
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
  referenceDesign: design(),
});

const codes = (issues: { code: string }[]) => issues.map((issue) => issue.code);

describe("routes", () => {
  it("expands waypoints into the cells walked, corners included once", () => {
    expect(routeCells([[0, 0], [2, 0], [2, 1]])).toEqual([[0, 0], [1, 0], [2, 0], [2, 1]]);
  });
});

describe("buildNetwork", () => {
  it("turns a design into the solver's network: length = cells walked * cell length", () => {
    const { network, unconnectedLoadIds } = buildNetwork(level(), design());
    const [circuit] = network.circuits;

    expect(unconnectedLoadIds).toEqual([]);
    expect(circuit!.breaker).toEqual({ id: "c1:mcb", rating_A: 10, overloadTripCurrent_A: 13, instantTripCurrent_A: 50 });
    expect(circuit!.cables).toHaveLength(1);
    const trunk = circuit!.cables[0]!;
    expect(trunk.length_m).toBe(40);
    expect(trunk.resistivity_ohm_mm2_per_m).toBe(0.0225);
    expect(trunk.next.map((run) => run.id)).toEqual(["k2", "k3"]);
    expect(trunk.next[1]!.length_m).toBe(15);
    expect(trunk.next[1]!.loads).toEqual([{ id: "turret1", power_W: 690, maxVoltageDropPercent: 3 }]);
  });

  it("gives the drop a student can work out by hand", () => {
    // trunk: R = 0.0225 * 40 / 1.5 = 0.6 ohm, 4 A -> 4.8 V; branch: R = 0.225 ohm, 3 A -> 1.35 V
    const solved = solveCircuit(buildNetwork(level(), design()).network);
    expect(solved.loads["turret1"]!.voltageDrop_V).toBeCloseTo(6.15, 10);
    expect(solved.loads["turret1"]!.withinLimit).toBe(true);
  });

  it("lists the loads no cable ends at", () => {
    const partial = design();
    partial.cables = partial.cables.filter((cable) => cable.id !== "k2");
    expect(buildNetwork(level(), partial).unconnectedLoadIds).toEqual(["lamp1"]);
  });

  it("can build an over-budget design for a live preview", () => {
    const poor = { ...level(), budget: 5 };
    expect(() => buildNetwork(poor, design())).toThrow();
    expect(buildNetwork(poor, design(), { allowOverBudget: true }).network.circuits).toHaveLength(1);
  });

  it("refuses a design with issues", () => {
    const bad = design();
    bad.circuits[0]!.breakerOptionId = "nope";
    expect(() => buildNetwork(level(), bad)).toThrow();
  });
});

describe("designCost", () => {
  it("adds the breakers and every cell of cable", () => {
    // 10 + (8 + 2 + 3) cells * 1
    expect(designCost(level(), design())).toBe(23);
  });
});

describe("checkDesign", () => {
  it("accepts the reference design", () => {
    expect(checkDesign(level(), design())).toEqual([]);
  });

  it("rejects unknown options, circuits and feeds", () => {
    const bad = design();
    bad.circuits[0]!.breakerOptionId = "b99";
    bad.cables[0]!.cableOptionId = "al-1";
    bad.cables[1]!.feed = { cableId: "k9" };
    bad.cables[2]!.feed = { circuitId: "c9" };
    expect(codes(checkDesign(level(), bad))).toEqual(
      expect.arrayContaining(["unknown-breaker-option", "unknown-cable-option", "unknown-circuit", "unknown-feed"]),
    );
  });

  it("rejects duplicate ids", () => {
    const bad = design();
    bad.cables[2]!.id = "k2";
    expect(codes(checkDesign(level(), bad))).toContain("duplicate-id");
  });

  it("rejects diagonal, empty and off-grid routes", () => {
    const diagonal = design();
    diagonal.cables[1]!.route = [[3, 3], [2, 2]];
    expect(codes(checkDesign(level(), diagonal))).toContain("route-not-straight");

    const empty = design();
    empty.cables[1]!.route = [[3, 3], [3, 3]];
    expect(codes(checkDesign(level(), empty))).toContain("route-not-straight");

    const off = design();
    off.cables[2]!.route = [[3, 3], [9, 3]];
    expect(codes(checkDesign(level(), off))).toContain("route-off-grid");
  });

  it("requires a route to start at the board or at the end of the cable that feeds it", () => {
    const root = design();
    root.cables[0]!.route = [[3, 10], [3, 3]];
    expect(codes(checkDesign(level(), root))).toContain("route-wrong-start");

    const child = design();
    child.cables[1]!.route = [[3, 4], [1, 4]];
    expect(codes(checkDesign(level(), child))).toContain("route-wrong-start");
  });

  it("rejects cables that feed each other in a loop", () => {
    const loop = design();
    loop.cables[0]!.feed = { cableId: "k2" };
    expect(codes(checkDesign(level(), loop))).toContain("feed-cycle");
  });

  it("rejects two cables ending at the same load", () => {
    const twice = design();
    twice.cables.push({ id: "k4", feed: { cableId: "k1" }, cableOptionId: "cu-1.5", route: [[3, 3], [3, 2], [1, 2], [1, 3]] });
    expect(codes(checkDesign(level(), twice))).toContain("load-fed-twice");
  });

  it("rejects a design over budget", () => {
    const poor = { ...level(), budget: 20 };
    expect(codes(checkDesign(poor, design()))).toContain("over-budget");
  });
});

describe("checkLevel", () => {
  it("accepts a valid level", () => {
    expect(levelSchema.safeParse(level()).success).toBe(true);
    expect(checkLevel(level())).toEqual([]);
  });

  it("rejects device data that cannot be right: tripping current must exceed In, instant must exceed overload", () => {
    const bad = level();
    bad.breakerOptions[0]!.overloadTripCurrent_A = 9;
    bad.breakerOptions[1]!.instantTripCurrent_A = 15;
    expect(codes(checkLevel(bad))).toEqual(["breaker-data", "breaker-data"]);
  });

  it("rejects cross-sections outside the standard series", () => {
    const bad = level();
    bad.cableOptions[0]!.crossSection_mm2 = 2;
    expect(codes(checkLevel(bad))).toContain("non-standard-cross-section");
  });

  it("rejects job-spec values outside their sane ranges", () => {
    const bad = level();
    bad.supply.loopImpedance_ohm = 20;
    bad.loads[1]!.maxVoltageDropPercent = 25;
    bad.supply.nominalVoltage_V = 400;
    expect(codes(checkLevel(bad)).sort()).toEqual(["out-of-range", "out-of-range", "out-of-range"]);
  });

  it("tiers 1-2 never offer a cross-section the level's loads could overload (4 A/mm² guard)", () => {
    const heavy = level();
    // total 4 A + 2300 W = 14 A; 14 / 1.5 > 4 and 14 / 2.5 > 4
    heavy.loads.push({ id: "heater", kind: "lamp", power_W: 2300, cell: [6, 6] });
    expect(codes(checkLevel(heavy))).toContain("unsafe-cable-option");
  });

  it("requires the capacity and MCB tables from tier 3 on", () => {
    const tier3 = { ...level(), tier: 3 as const };
    expect(codes(checkLevel(tier3))).toContain("missing-required-table");
    expect(
      checkLevel({ ...tier3, requiresTables: ["current-carrying-capacity", "mcb-trip-characteristics"] }),
    ).toEqual([]);
  });

  it("rejects board or loads off the grid or on the same cell", () => {
    const bad = level();
    bad.loads[0]!.cell = [3, 11];
    bad.loads[1]!.cell = [8, 0];
    expect(codes(checkLevel(bad)).sort()).toEqual(["cell-off-grid", "cell-taken"].sort());
  });

  it("rejects a prediction about a load that does not exist", () => {
    const bad = level();
    bad.prediction = { quantity: "load-current", loadId: "ghost" };
    expect(codes(checkLevel(bad))).toContain("unknown-prediction-target");
  });

  it("must be solvable: the reference design powers every load within limits and budget, nothing trips", () => {
    const tight = level();
    tight.loads[1]!.maxVoltageDropPercent = 2; // the reference design gives 2,67 %
    expect(codes(checkLevel(tight))).toContain("reference-design-fails");

    const tripping = level();
    tripping.breakerOptions[0]!.rating_A = 3;
    tripping.breakerOptions[0]!.overloadTripCurrent_A = 4; // the design draws 4 A
    expect(codes(checkLevel(tripping))).toContain("reference-design-fails");

    const unlit = level();
    unlit.referenceDesign.cables = unlit.referenceDesign.cables.filter((cable) => cable.id !== "k3");
    expect(codes(checkLevel(unlit))).toContain("reference-design-fails");
  });
});

describe("playableLevel", () => {
  it("drops the answer key and the review notes", () => {
    const withNotes: Level = { ...level(), verify: ["check the breaker data"] };
    expect(isUnreviewedLevel(withNotes)).toBe(true);
    expect(isUnreviewedLevel(level())).toBe(false);
    const playable = playableLevel(withNotes);
    expect(playable).not.toHaveProperty("referenceDesign");
    expect(playable).not.toHaveProperty("verify");
  });
});

describe("levelLockState", () => {
  it("is open without required tables", () => {
    expect(levelLockState(level(), [])).toEqual({ locked: false, unmet: [] });
  });

  it("stays locked until every required table is verified", () => {
    const tier3: Level = { ...level(), tier: 3, requiresTables: ["current-carrying-capacity", "mcb-trip-characteristics"] };
    const state = levelLockState(tier3, [
      { key: "current-carrying-capacity", latest: { status: "verified" }, liveVersion: 1 },
    ]);
    expect(state).toEqual({ locked: true, unmet: ["mcb-trip-characteristics"] });
  });

  it("knows the MCB table as a required reference table", () => {
    expect(REQUIRED_TABLES.map((table) => table.key)).toContain("mcb-trip-characteristics");
  });
});
