import { describe, expect, it } from "vitest";
import {
  buildNetwork,
  checkDesign,
  checkLevel,
  designCost,
  designReadiness,
  isUnreviewedLevel,
  levelLockState,
  levelSchema,
  playableLevel,
  routeCells,
  type Design,
  type Level,
} from "./level.js";
import { solveCircuit } from "./circuit.js";
import { straightThrough } from "./wiring.js";
import { REQUIRED_TABLES } from "../../reference/required.js";

/*
 * Device data, limits and prices here are made up for the tests (class B "job
 * spec", docs/POWER_DEFENCE.md §7.1), not values from a standard.
 *
 * The reference layout (cell length 5 m): board (3,11) -> junction box (3,3),
 * then the lamp at (1,3) and the heat tower at (6,3). The store (2,10)-(4,11)
 * holds the board; a crate stands at (4,10).
 *   l1 230 W -> 1 A, t1 690 W -> 3 A
 *   k1 board -> box: 8 cells = 40 m, k2 -> lamp: 10 m, k3 -> heat tower: 15 m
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
  referenceCampaign: [design()],
  nights: [],
});

const codes = (issues: { code: string }[]) => issues.map((issue) => issue.code);

describe("routes", () => {
  it("expands waypoints into the cells walked, corners included once", () => {
    expect(routeCells([[0, 0], [2, 0], [2, 1]])).toEqual([[0, 0], [1, 0], [2, 0], [2, 1]]);
  });
});

describe("buildNetwork", () => {
  it("turns a design into the solver's network: runs branch in the junction box", () => {
    const { network, unconnectedLoadIds } = buildNetwork(level(), design());
    const [circuit] = network.circuits;

    expect(unconnectedLoadIds).toEqual([]);
    expect(circuit!.breaker).toEqual({ id: "c1:mcb", rating_A: 10, overloadTripCurrent_A: 13, instantTripCurrent_A: 50 });
    expect(circuit!.cables).toHaveLength(1);
    const trunk = circuit!.cables[0]!;
    expect(trunk.length_m).toBe(40);
    expect(trunk.loads).toEqual([]);
    expect(trunk.resistivity_ohm_mm2_per_m).toBe(0.0225);
    expect(trunk.next.map((run) => run.id)).toEqual(["k2", "k3"]);
    expect(trunk.next[1]!.length_m).toBe(15);
    expect(trunk.next[1]!.loads).toEqual([{ id: "t1", power_W: 690, maxVoltageDropPercent: 3 }]);
  });

  it("gives the drop a student can work out by hand", () => {
    // trunk: R = 0.0225 * 40 / 1.5 = 0.6 ohm, 4 A -> 4.8 V; branch: R = 0.225 ohm, 3 A -> 1.35 V
    const solved = solveCircuit(buildNetwork(level(), design()).network);
    expect(solved.loads["t1"]!.voltageDrop_V).toBeCloseTo(6.15, 10);
    expect(solved.loads["t1"]!.withinLimit).toBe(true);
  });

  it("lists placed loads no cable from the board reaches", () => {
    const partial = design();
    partial.cables = partial.cables.filter((cable) => cable.id !== "k2");
    partial.boxes[0]!.connectors = straightThrough(["k1", "k3"]);
    expect(buildNetwork(level(), partial).unconnectedLoadIds).toEqual(["l1"]);

    // A box nothing feeds: what hangs on it stays dark.
    const orphan = design();
    orphan.cables = orphan.cables.filter((cable) => cable.id !== "k1");
    orphan.boxes[0]!.connectors = straightThrough(["k2", "k3"]);
    expect(buildNetwork(level(), orphan).unconnectedLoadIds).toEqual(["l1", "t1"]);
  });

  it("never checks money; solves a preview despite wiring problems, but not a broken layout", () => {
    const poor = { ...level(), economy: { ...level().economy, startBudget: 5 } };
    expect(buildNetwork(poor, design()).network.circuits).toHaveLength(1);
    expect(buildNetwork(poor, design(), { preview: true }).network.circuits).toHaveLength(1);

    const staleWire = design();
    staleWire.boxes[0]!.connectors[0]!.wires.push({ cableId: "k9", conductor: "L" });
    expect(() => buildNetwork(level(), staleWire)).toThrow();
    expect(buildNetwork(level(), staleWire, { preview: true }).unconnectedLoadIds).toEqual([]);

    const bad = design();
    bad.circuits[0]!.breakerOptionId = "nope";
    expect(() => buildNetwork(level(), bad, { preview: true })).toThrow();
  });
});

describe("designCost", () => {
  it("adds breakers, loads, boxes and every cell of cable; connectors are free and unlimited", () => {
    // 10 + 0 + 2 + (8 + 2 + 3) * 1
    expect(designCost(level(), design())).toBe(25);
  });
});

describe("checkDesign", () => {
  it("accepts the reference design", () => {
    expect(checkDesign(level(), design())).toEqual([]);
  });

  it("rejects unknown options and circuits", () => {
    const bad = design();
    bad.circuits[0]!.breakerOptionId = "b99";
    bad.cables[0]!.cableOptionId = "al-1";
    bad.loads[0]!.optionId = "heater";
    bad.cables[0]!.circuitId = "c9";
    expect(codes(checkDesign(level(), bad))).toEqual(
      expect.arrayContaining([
        "unknown-breaker-option",
        "unknown-cable-option",
        "unknown-load-option",
        "unknown-circuit",
      ]),
    );
  });

  it("rejects duplicate ids", () => {
    const bad = design();
    bad.cables[2]!.id = "l1";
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

  it("a cable starts at the board or a junction box, never mid-air or at a load", () => {
    const midAir = design();
    midAir.cables[1]!.route = [[3, 4], [1, 4], [1, 3]];
    expect(codes(checkDesign(level(), midAir))).toContain("route-wrong-start");

    const fromLoad = design();
    fromLoad.boxes.push({ id: "x2", cell: [1, 5], connectors: [] });
    fromLoad.cables.push({ id: "k4", cableOptionId: "cu-1.5", route: [[1, 3], [1, 5]] });
    expect(codes(checkDesign(level(), fromLoad))).toContain("route-wrong-start");
  });

  it("a cable ends at a junction box or a load, never on an empty cell or the board", () => {
    const dangling = design();
    dangling.cables[1]!.route = [[3, 3], [2, 3]];
    expect(codes(checkDesign(level(), dangling))).toContain("route-wrong-end");

    const toBoard = design();
    toBoard.cables.push({ id: "k4", cableOptionId: "cu-1.5", route: [[3, 3], [3, 11]] });
    expect(codes(checkDesign(level(), toBoard))).toContain("route-wrong-end");
  });

  it("a cable from the board needs a circuit", () => {
    const loose = design();
    delete loose.cables[0]!.circuitId;
    expect(codes(checkDesign(level(), loose))).toContain("board-cable-needs-circuit");
  });

  it("rejects two cables feeding the same box or load", () => {
    const twice = design();
    twice.cables.push({ id: "k4", cableOptionId: "cu-1.5", route: [[3, 3], [3, 2], [1, 2], [1, 3]] });
    expect(codes(checkDesign(level(), twice))).toContain("fed-twice");
  });

  it("rejects boxes that feed each other in a loop", () => {
    const loop = design();
    loop.boxes.push({ id: "x2", cell: [3, 6], connectors: [] });
    loop.cables = [
      { id: "k5", cableOptionId: "cu-1.5", route: [[3, 3], [3, 6]] },
      { id: "k6", cableOptionId: "cu-1.5", route: [[3, 6], [4, 6], [4, 3], [3, 3]] },
    ];
    expect(codes(checkDesign(level(), loop))).toContain("feed-cycle");
  });

  it("rejects parts off the grid, on the board or on top of each other", () => {
    const stacked = design();
    stacked.loads[0]!.cell = [3, 3];
    stacked.boxes.push({ id: "x2", cell: [3, 11], connectors: [] });
    stacked.loads[1]!.cell = [9, 3];
    const found = codes(checkDesign(level(), stacked));
    expect(found).toContain("cell-off-grid");
    expect(found.filter((code) => code === "cell-taken")).toHaveLength(2);
  });

  it("limits no load: only the budget decides", () => {
    const extra = design();
    extra.loads.push({ id: "l2", optionId: "lamp-230", cell: [0, 3] });
    expect(checkDesign(level(), extra)).toEqual([]);

    const dear = level();
    dear.loadOptions[0]!.cost = 100;
    expect(codes(checkDesign(dear, extra))).toEqual(["over-budget"]);
  });

  it("fits only as many circuits as the board has slots", () => {
    const crowded = design();
    crowded.circuits.push({ id: "c2", breakerOptionId: "b10" }, { id: "c3", breakerOptionId: "b10" });
    expect(codes(checkDesign(level(), crowded))).toContain("board-full");
  });

  it("a box may be left unwired: the consequence shows at power-on, not as a design issue", () => {
    const empty = design();
    empty.boxes[0]!.connectors = [];
    expect(checkDesign(level(), empty)).toEqual([]);
  });

  it("a connector takes any number of wires, but only wires of cables in its box, each once", () => {
    const busy = design();
    busy.boxes.push({ id: "x2", cell: [3, 1], connectors: [] });
    busy.cables.push({ id: "k4", cableOptionId: "cu-1.5", route: [[3, 3], [3, 1]] });
    busy.boxes[0]!.connectors = straightThrough(["k1", "k2", "k3", "k4"]);
    expect(checkDesign(level(), busy)).toEqual([]);

    const foreign = design();
    foreign.boxes[0]!.connectors[0]!.wires.push({ cableId: "k9", conductor: "L" });
    expect(checkDesign(level(), foreign)).toEqual([{ code: "wire-invalid", id: "x1" }]);

    const twice = design();
    twice.boxes[0]!.connectors[1]!.wires.push({ cableId: "k1", conductor: "L" });
    expect(checkDesign(level(), twice)).toEqual([{ code: "wire-invalid", id: "x1" }]);
  });

  it("keeps loads and boxes off the store, walls, fences and crates; cables may cross them", () => {
    const walled = { ...level(), structures: [...level().structures, { id: "w1", kind: "wall" as const, from: [0, 6] as [number, number], to: [7, 6] as [number, number] }] };
    // k1 crosses the store and the new wall: allowed.
    expect(checkDesign(walled, design())).toEqual([]);
    const onWall = design();
    onWall.loads[0]!.cell = [1, 6];
    onWall.cables[1]!.route = [[3, 3], [1, 3], [1, 6]];
    expect(codes(checkDesign(walled, onWall))).toContain("cell-blocked");
    const onCrate = design();
    onCrate.boxes[0]!.cell = [4, 10];
    expect(codes(checkDesign(level(), onCrate))).toContain("cell-blocked");
  });

  it("rejects a design over budget", () => {
    const poor = { ...level(), economy: { ...level().economy, startBudget: 20 } };
    expect(codes(checkDesign(poor, design()))).toContain("over-budget");
  });
});

describe("designReadiness", () => {
  it("is ready when the design is valid and everything is placed and connected", () => {
    expect(designReadiness(level(), design())).toEqual({
      ready: true,
      issues: [],
      unconnectedLoadIds: [],
      noLoads: false,
    });
  });

  it("asks for no particular loads, but needs at least one (Q44)", () => {
    const lampOnly = design();
    lampOnly.loads = lampOnly.loads.filter((load) => load.id === "l1");
    lampOnly.cables = lampOnly.cables.filter((cable) => cable.id !== "k3");
    lampOnly.boxes[0]!.connectors = straightThrough(["k1", "k2"]);
    expect(designReadiness(level(), lampOnly)).toMatchObject({ ready: true, noLoads: false });

    const empty = { circuits: [], loads: [], boxes: [], cables: [] };
    expect(designReadiness(level(), empty)).toMatchObject({ ready: false, noLoads: true });
  });

  it("lets the player place loads anywhere free: there are no required areas (Q38)", () => {
    const moved = design();
    moved.loads[0]!.cell = [1, 6];
    moved.cables[1]!.route = [[3, 3], [2, 3], [2, 6], [1, 6]];
    expect(designReadiness(level(), moved)).toMatchObject({ ready: true });
  });

  it("is not ready with an unconnected load or with an issue", () => {
    const partial = design();
    partial.cables = partial.cables.filter((cable) => cable.id !== "k2");
    expect(designReadiness(level(), partial)).toMatchObject({ ready: false, unconnectedLoadIds: ["l1"] });

    const poor = { ...level(), economy: { ...level().economy, startBudget: 5 } };
    expect(codes(designReadiness(poor, design()).issues)).toEqual(["over-budget"]);
    expect(designReadiness(poor, design()).ready).toBe(false);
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
    bad.loadOptions[1]!.maxVoltageDropPercent = 25;
    bad.supply.nominalVoltage_V = 400;
    expect(codes(checkLevel(bad)).sort()).toEqual(["out-of-range", "out-of-range", "out-of-range"]);
  });

  it("tiers 1-2 never offer a cross-section the reference loads could overload (4 A/mm² guard)", () => {
    const heavy = level();
    // Each load of the reference design counted as the strongest of its kind:
    // 5 A + 3 A = 8 A; 8 / 1.5 > 4
    heavy.loadOptions.push({ id: "heater", kind: "lamp", power_W: 1150, cost: 0 });
    expect(codes(checkLevel(heavy))).toContain("unsafe-cable-option");
  });

  it("requires the capacity and MCB tables from tier 3 on", () => {
    const tier3 = { ...level(), tier: 3 as const };
    expect(codes(checkLevel(tier3))).toContain("missing-required-table");
    expect(
      checkLevel({ ...tier3, requiresTables: ["current-carrying-capacity", "mcb-trip-characteristics"] }),
    ).toEqual([]);
  });

  it("rejects a board or structure off the grid, and an inverted structure", () => {
    const bad = level();
    bad.board.cell = [8, 11];
    bad.structures.push(
      { id: "wall-1", kind: "wall", from: [0, 2], to: [0, 12] },
      { id: "wall-2", kind: "wall", from: [7, 4], to: [5, 2] },
    );
    // The board off the grid is outside the store too.
    expect(codes(checkLevel(bad)).sort()).toEqual(["area-invalid", "board-outside-store", "cell-off-grid", "cell-off-grid"]);
  });

  it("has exactly one store, and the board stands in it", () => {
    expect(codes(checkLevel({ ...level(), structures: [] }))).toContain("store-missing");
    const twice = { ...level(), structures: [...level().structures, { id: "s2", kind: "store" as const, from: [0, 0] as [number, number], to: [0, 0] as [number, number] }] };
    expect(codes(checkLevel(twice))).toContain("store-missing");
    const away = { ...level(), structures: [{ id: "store", kind: "store" as const, from: [0, 0] as [number, number], to: [1, 1] as [number, number] }] };
    expect(codes(checkLevel(away))).toContain("board-outside-store");
  });

  it("rejects structures and crates off the grid", () => {
    const off = { ...level(), crates: [[9, 0]] as [number, number][] };
    expect(checkLevel(off)).toContainEqual({ code: "cell-off-grid", detail: "crate 1" });
  });

  it("introduces only catalogue parts the tier has unlocked", () => {
    expect(checkLevel({ ...level(), newParts: ["lamp", "heat-tower"] })).toEqual([]);
    expect(checkLevel({ ...level(), newParts: ["ghost"] })).toContainEqual({ code: "unknown-part", detail: "ghost" });
    expect(checkLevel({ ...level(), newParts: ["rcd"] })).toContainEqual({ code: "unknown-part", detail: "rcd" });
  });

  it("must be solvable: the reference design is ready, within limits and budget, nothing trips", () => {
    const tight = level();
    tight.loadOptions[1]!.maxVoltageDropPercent = 2; // the reference design gives 2,67 %
    expect(codes(checkLevel(tight))).toContain("reference-design-fails");

    const tripping = level();
    tripping.breakerOptions[0]!.rating_A = 3;
    tripping.breakerOptions[0]!.overloadTripCurrent_A = 4; // the design draws 4 A
    expect(codes(checkLevel(tripping))).toContain("reference-design-fails");

    const unlit = level();
    unlit.referenceCampaign[0]!.cables = unlit.referenceCampaign[0]!.cables.filter((cable) => cable.id !== "k3");
    unlit.referenceCampaign[0]!.boxes[0]!.connectors = straightThrough(["k1", "k2"]);
    expect(codes(checkLevel(unlit))).toContain("reference-design-fails");
  });

  it("the reference design is wired correctly: no fault, every load lit, nothing to report", () => {
    const swapped = level();
    swapped.referenceCampaign[0]!.boxes[0]!.connectors = [
      { wires: [{ cableId: "k1", conductor: "L" }, { cableId: "k2", conductor: "N" }, { cableId: "k3", conductor: "L" }] },
      { wires: [{ cableId: "k1", conductor: "N" }, { cableId: "k2", conductor: "L" }, { cableId: "k3", conductor: "N" }] },
      { wires: [{ cableId: "k1", conductor: "PE" }, { cableId: "k2", conductor: "PE" }, { cableId: "k3", conductor: "PE" }] },
    ];
    expect(checkLevel(swapped)).toContainEqual({ code: "reference-design-fails", detail: "wiring: l1 polarity" });

    const unwired = level();
    unwired.referenceCampaign[0]!.boxes[0]!.connectors = [];
    expect(checkLevel(unwired)).toContainEqual({ code: "reference-design-fails", detail: "wiring: l1 no-line, no-pe" });
  });
});

describe("the nights (PD4, PD10b)", () => {
  const rules = (): NonNullable<Level["night"]> => ({
    overloadTripDelay_s: 2,
    storeHealth: 100,
    zombies: {
      walker: { health: 10, speed_cellsPerS: 1, damagePerS: 5 },
      "cable-biter": { health: 10, speed_cellsPerS: 1, damagePerS: 5, biteTime_s: 2 },
    },
    lamp: { radius_cells: 2 },
    turrets: { "heat-tower-690": { range_cells: 3, damagePerS: 10 } },
  });
  const waves = (): Level["nights"][number] => ({ duration_s: 60, waves: [{ at_s: 5, kind: "walker", count: 3 }] });
  const nightly = (over: Partial<Level> = {}): Level => ({ ...level(), night: rules(), nights: [waves()], ...over });

  it("accepts a level with a night", () => {
    expect(checkLevel(nightly())).toEqual([]);
    const parsed = levelSchema.parse(nightly());
    expect(parsed.night).toEqual(rules());
    expect(parsed.nights).toEqual([waves()]);
  });

  it("a level without nights parses with none", () => {
    const { nights: _nights, ...file } = level();
    expect(levelSchema.parse(file).nights).toEqual([]);
  });

  it("needs night data for every turret on offer", () => {
    expect(checkLevel(nightly({ night: { ...rules(), turrets: {} } }))).toEqual([
      { code: "night-invalid", detail: "no data for heat-tower-690" },
    ]);
  });

  it("needs the rules with nights, and nights with the rules", () => {
    expect(checkLevel(nightly({ night: undefined }))).toEqual([{ code: "night-invalid", detail: "nights need the night rules" }]);
    expect(checkLevel(nightly({ nights: [] }))).toEqual([{ code: "night-invalid", detail: "night rules without nights" }]);
  });

  it("needs every wave before dawn and data for every zombie kind it sends", () => {
    const late = waves();
    late.waves.push({ at_s: 60, kind: "walker", count: 1 });
    expect(checkLevel(nightly({ nights: [late] }))).toEqual([{ code: "night-invalid", detail: "night 1 wave 2 after dawn" }]);

    const unknown = rules();
    delete unknown.zombies["cable-biter"];
    const biters = waves();
    biters.waves.push({ at_s: 10, kind: "cable-biter", count: 1 });
    expect(checkLevel(nightly({ night: unknown, nights: [biters] }))).toEqual([
      { code: "night-invalid", detail: "no data for cable-biter" },
    ]);

    const noBite = rules();
    delete noBite.zombies["cable-biter"]!.biteTime_s;
    expect(codes(checkLevel(nightly({ night: noBite })))).toEqual(["night-invalid"]);
  });

  it("needs one reference day per night", () => {
    expect(checkLevel(nightly({ nights: [waves(), waves()] }))).toEqual([
      { code: "reference-campaign-length", detail: "1 day(s) for 2 night(s)" },
    ]);
    expect(checkLevel(nightly({ nights: [waves(), waves()], referenceCampaign: [design(), design()] }))).toEqual([]);
  });

  it("checks every reference day; only day 1 must fit the start budget", () => {
    const bigger = design();
    bigger.boxes.push({ id: "x9", cell: [0, 0], connectors: [] });
    const poor = nightly({
      nights: [waves(), waves()],
      referenceCampaign: [design(), bigger],
      economy: { ...level().economy, startBudget: designCost(playableLevel(level()), design()) },
    });
    expect(checkLevel(poor)).toEqual([]);

    const broken = design();
    broken.loads.push({ id: "l9", optionId: broken.loads[0]!.optionId, cell: [0, 0] });
    expect(checkLevel(nightly({ nights: [waves(), waves()], referenceCampaign: [design(), broken] }))).toContainEqual({
      code: "reference-design-fails",
      detail: "day 2: unconnected: l9",
    });
  });
});

describe("playableLevel", () => {
  it("drops the answer key and the review notes", () => {
    const withNotes: Level = { ...level(), verify: ["check the breaker data"] };
    expect(isUnreviewedLevel(withNotes)).toBe(true);
    expect(isUnreviewedLevel(level())).toBe(false);
    const playable = playableLevel(withNotes);
    expect(playable).not.toHaveProperty("referenceCampaign");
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
