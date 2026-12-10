import { describe, expect, it } from "vitest";
import { buildNetwork, circuitBreakerId, type Design, type Level } from "./level.js";
import { solveCircuit } from "./circuit.js";
import { straightThrough } from "./wiring.js";
import {
  lampRadius,
  nightContext,
  nightOutcome,
  runNight,
  spawnZombie,
  startNight,
  STEP_S,
  stepNight,
  type LoggedAction,
  type NightAction,
  type NightContext,
  type NightState,
} from "./sim.js";

/*
 * Device data, prices and every night number here are made up for the tests
 * (job spec and game-only data, docs/POWER_DEFENCE.md §3, §7.1).
 *
 * The yard (8 x 8, 5 m per cell): the store (3,3)-(4,4) holds the board at
 * (3,4); one crate at (1,6).
 *   c1: k1 board (3,4) -> lamp l1 (3,1), straight up through (3,3) and (3,2)
 *   c2: k2 board (3,4) -> heat tower t1 (6,4), through (4,4) and (5,4)
 * Cells under the store are not exposed; (3,2), (3,1), (5,4), (6,4) are.
 */
const level = (): Level => ({
  id: "night-test",
  tier: 1,
  topics: ["ohms-law"],
  requiresTables: [],
  grid: { width: 8, height: 8, cellLength_m: 5 },
  board: { cell: [3, 4], slots: 2 },
  supply: {
    nominalVoltage_V: 230,
    loopImpedance_ohm: 0.4,
    mainBreaker: { id: "main", rating_A: 25, overloadTripCurrent_A: 30, instantTripCurrent_A: 500 },
  },
  breakerOptions: [{ id: "b10", rating_A: 10, overloadTripCurrent_A: 13, instantTripCurrent_A: 50, cost: 10 }],
  cableOptions: [{ id: "cu-1.5", material: "copper", crossSection_mm2: 1.5, costPerCell: 1 }],
  loadOptions: [
    { id: "lamp-230", kind: "lamp", power_W: 230, cost: 0 },
    { id: "heat-tower-690", kind: "heat-tower", power_W: 690, cost: 0 },
  ],
  structures: [{ id: "store", kind: "store", from: [3, 3], to: [4, 4] }],
  crates: [[1, 6]],
  newParts: [],
  junctionBox: { cost: 2 },
  economy: { startBudget: 100, nightPay: 0, crateValue: 0, cleanBonus: 0, refundRate: 0.5 },
  referenceCampaign: [design()],
  nights: [{ duration_s: 30, waves: [{ at_s: 20, kind: "walker", count: 3 }] }],
  night: {
    overloadTripDelay_s: 2,
    storeHealth: 50,
    zombies: {
      walker: { health: 10, speed_cellsPerS: 1, damagePerS: 5, carryTime_s: 1 },
      "cable-biter": { health: 10, speed_cellsPerS: 1, damagePerS: 5, biteTime_s: 1 },
    },
    lamp: { radius_cells: 2 },
    turrets: { "heat-tower-690": { range_cells: 3, damagePerS: 10 } },
  },
});

function design(): Design {
  return {
    circuits: [
      { id: "c1", breakerOptionId: "b10" },
      { id: "c2", breakerOptionId: "b10" },
    ],
    loads: [
      { id: "l1", optionId: "lamp-230", cell: [3, 1] },
      { id: "t1", optionId: "heat-tower-690", cell: [6, 4] },
    ],
    boxes: [],
    cables: [
      { id: "k1", circuitId: "c1", cableOptionId: "cu-1.5", route: [[3, 4], [3, 1]] },
      { id: "k2", circuitId: "c2", cableOptionId: "cu-1.5", route: [[3, 4], [6, 4]] },
    ],
  };
}

const C1 = circuitBreakerId("c1");
const C2 = circuitBreakerId("c2");

/** Steps for a while; actions are applied on the first step. */
function advance(ctx: NightContext, state: NightState, seconds: number, actions: NightAction[] = []): NightState {
  let next = state;
  const steps = Math.round(seconds / STEP_S);
  for (let i = 0; i < steps; i++) next = stepNight(ctx, next, i === 0 ? actions : []);
  return next;
}

/** Delivered power share of a load in the design as built, from the solver directly. */
function share(lvl: Level, loadId: string, ratedW: number) {
  const solved = solveCircuit(buildNetwork(lvl, lvl.referenceCampaign[0]!).network);
  return solved.loads[loadId]!.deliveredPower_W / ratedW;
}

describe("start of the night", () => {
  it("every breaker on, every load at its delivered power", () => {
    const ctx = nightContext(level(), design());
    const state = startNight(ctx, 7);
    expect(state.breakers).toEqual({ main: "on", [C1]: "on", [C2]: "on" });
    expect(state.power.l1).toBeCloseTo(share(level(), "l1", 230), 12);
    expect(state.power.t1).toBeCloseTo(share(level(), "t1", 690), 12);
    expect(state.storeHealth).toBe(50);
    expect(state.crates).toEqual([[1, 6]]);
  });

  it("plans the waves from the seed: same seed, same spawn cells, on the yard's edge", () => {
    const ctx = nightContext(level(), design());
    const a = startNight(ctx, 1).spawnPlan;
    expect(startNight(ctx, 1).spawnPlan).toEqual(a);
    expect(startNight(ctx, 2).spawnPlan).not.toEqual(a);
    expect(a).toHaveLength(3);
    for (const spawn of a) {
      const [x, y] = spawn.cell;
      expect(x === 0 || y === 0 || x === 7 || y === 7).toBe(true);
      expect(spawn.at_s).toBeGreaterThanOrEqual(20);
    }
  });

  it("lights a radius that follows delivered power (radius ∝ √P)", () => {
    const ctx = nightContext(level(), design());
    const state = startNight(ctx, 1);
    expect(lampRadius(ctx, state, "l1")).toBeCloseTo(2 * Math.sqrt(share(level(), "l1", 230)), 12);
    expect(lampRadius(ctx, advance(ctx, state, STEP_S, [{ kind: "load", loadId: "l1", on: false }]), "l1")).toBe(0);
  });
});

describe("zombies", () => {
  it("a walker goes for the nearest crate and, after its carry time there, carries it off", () => {
    const ctx = nightContext(level(), design());
    let state = spawnZombie(ctx, startNight(ctx, 1), "walker", [0, 7]);
    // One cell to walk (1 s), then 1 s at the crate
    state = advance(ctx, state, 1.5);
    expect(state.crates).toEqual([[1, 6]]);
    expect(state.zombies[0]!.mode).toBe("carry");
    state = advance(ctx, state, 1);
    expect(state.crates).toEqual([]);
    expect(state.zombies).toEqual([]);
    expect(state.events.map((event) => event.kind)).toContain("crate-taken");
  });

  it("a walker at the store damages it; a destroyed store ends the night", () => {
    const ctx = nightContext(level(), design());
    let state = spawnZombie(ctx, startNight(ctx, 1), "walker", [2, 3]);
    state = advance(ctx, state, 4);
    // The first step is the arrival; the attack starts on the next one.
    expect(state.storeHealth).toBeCloseTo(50 - 5 * (4 - STEP_S), 6);
    state = advance(ctx, state, 7);
    expect(state.ended).toBe("store-destroyed");
    expect(state.events.at(-1)!.kind).toBe("store-destroyed");
    expect(advance(ctx, state, 1).step).toBe(state.step);
  });

  it("a heat tower burns a zombie it can see, at a rate that follows delivered power", () => {
    const ctx = nightContext(level(), design());
    let state = spawnZombie(ctx, startNight(ctx, 1), "walker", [4, 2]);
    state = advance(ctx, state, 0.2);
    expect(state.zombies[0]!.health).toBeCloseTo(10 - 10 * share(level(), "t1", 690) * 0.2, 6);
    expect(state.firing).toEqual({ t1: state.zombies[0]!.id });
  });

  it("a stronger tower burns faster: each load option has its own damage", () => {
    const two = level();
    two.loadOptions.push({ id: "heat-tower-1000", kind: "heat-tower", power_W: 1000, cost: 0 });
    two.night!.turrets["heat-tower-1000"] = { range_cells: 3, damagePerS: 20 };
    two.referenceCampaign[0]!.loads[1]!.optionId = "heat-tower-1000";
    const ctx = nightContext(two, two.referenceCampaign[0]!);
    const state = advance(ctx, spawnZombie(ctx, startNight(ctx, 1), "walker", [4, 2]), 0.2);
    expect(state.zombies[0]!.health).toBeCloseTo(10 - 20 * share(two, "t1", 1000) * 0.2, 6);
  });

  it("turrets do not see in the dark: with the lamp off, nothing is burnt", () => {
    const ctx = nightContext(level(), design());
    let state = spawnZombie(ctx, startNight(ctx, 1), "walker", [4, 2]);
    state = advance(ctx, state, 0.2, [{ kind: "load", loadId: "l1", on: false }]);
    expect(state.zombies[0]!.health).toBe(10);
    expect(state.firing).toEqual({});
  });

  it("a burnt zombie is gone and counted", () => {
    const ctx = nightContext(level(), design());
    let state = spawnZombie(ctx, startNight(ctx, 1), "walker", [4, 2]);
    state = advance(ctx, state, 1.5);
    expect(state.zombies).toEqual([]);
    expect(state.killed).toBe(1);
  });
});

describe("electrical events at night", () => {
  it("a cable biter bites a loose cable through: a short circuit there trips its breaker at once", () => {
    const ctx = nightContext(level(), design());
    let state = spawnZombie(ctx, startNight(ctx, 1), "cable-biter", [3, 2]);
    state = advance(ctx, state, 1.1);
    // (3,2) is step 2 of k1's 3 steps
    expect(state.damage).toEqual([{ cableId: "k1", position: 2 / 3, cell: [3, 2] }]);
    expect(state.breakers).toEqual({ main: "on", [C1]: "tripped", [C2]: "on" });
    expect(state.events.filter((event) => event.kind !== "wave").map((event) => event.kind)).toEqual(["cable-bitten", "trip"]);
    expect(state.events.find((event) => event.kind === "trip")).toMatchObject({ breakerId: C1, cause: "short-circuit" });
    expect(state.power.l1).toBe(0);
    expect(state.power.t1).toBeGreaterThan(0.99);
  });

  it("resetting onto a damaged cable trips again; switching the circuit off isolates it", () => {
    const ctx = nightContext(level(), design());
    let state = advance(ctx, spawnZombie(ctx, startNight(ctx, 1), "cable-biter", [3, 2]), 1.1);
    state = advance(ctx, state, STEP_S, [{ kind: "breaker", breakerId: C1, on: true }]);
    expect(state.breakers[C1]).toBe("tripped");
    expect(state.events.filter((event) => event.kind === "trip")).toHaveLength(2);
    state = advance(ctx, state, STEP_S, [{ kind: "breaker", breakerId: C1, on: false }]);
    expect(state.breakers[C1]).toBe("off");
  });

  it("the main switch off darkens everything", () => {
    const ctx = nightContext(level(), design());
    const state = advance(ctx, startNight(ctx, 1), STEP_S, [{ kind: "breaker", breakerId: "main", on: false }]);
    expect(state.power).toEqual({ l1: 0, t1: 0 });
  });

  it("an overload trips only after the level's stated delay", () => {
    const heavy = level();
    heavy.loadOptions[1]!.power_W = 2990; // 13 A: reaches the b10's overload tripping current
    const ctx = nightContext(heavy, design());
    let state = advance(ctx, startNight(ctx, 1), 1.9);
    expect(state.breakers[C2]).toBe("on");
    state = advance(ctx, state, 0.2);
    expect(state.breakers[C2]).toBe("tripped");
    expect(state.events.find((event) => event.kind === "trip")).toMatchObject({ breakerId: C2, cause: "overload" });
    // Switching a load off stops the clock
    const shed = advance(ctx, startNight(ctx, 1), 3, [{ kind: "load", loadId: "t1", on: false }]);
    expect(shed.breakers[C2]).toBe("on");
  });

  it("a short circuit wired at power-on trips at the first step", () => {
    const boxed = design();
    boxed.boxes = [
      {
        id: "x1",
        cell: [3, 2],
        connectors: [
          { wires: [{ cableId: "k1", conductor: "L" }, { cableId: "k1", conductor: "N" }, { cableId: "k3", conductor: "L" }] },
          { wires: [{ cableId: "k3", conductor: "N" }] },
          { wires: [{ cableId: "k1", conductor: "PE" }, { cableId: "k3", conductor: "PE" }] },
        ],
      },
    ];
    boxed.cables = [
      { id: "k1", circuitId: "c1", cableOptionId: "cu-1.5", route: [[3, 4], [3, 2]] },
      { id: "k3", cableOptionId: "cu-1.5", route: [[3, 2], [3, 1]] },
      boxed.cables[1]!,
    ];
    const ctx = nightContext(level(), boxed);
    const state = advance(ctx, startNight(ctx, 1), STEP_S);
    expect(state.breakers[C1]).toBe("tripped");
    expect(state.events[0]).toMatchObject({ kind: "trip", breakerId: C1, cause: "short-circuit" });

    const straight = { ...boxed, boxes: [{ ...boxed.boxes[0]!, connectors: straightThrough(["k1", "k3"]) }] };
    const fine = nightContext(level(), straight);
    expect(advance(fine, startNight(fine, 1), STEP_S).breakers[C1]).toBe("on");
  });
});

describe("dawn and replay", () => {
  it("the night ends at dawn; the outcome counts what is left", () => {
    const calm = level();
    calm.night!.storeHealth = 1000; // the walkers cannot end the night early
    const ctx = nightContext(calm, design());
    const state = advance(ctx, startNight(ctx, 3), 31);
    expect(state.ended).toBe("dawn");
    expect(state.events.at(-1)!.kind).toBe("dawn");
    expect(state.events.filter((event) => event.kind === "wave")).toHaveLength(1);
    const outcome = nightOutcome(ctx, state);
    expect(outcome).toMatchObject({ survived: true, cratesTotal: 1, zombiesTotal: 3, storeHealthMax: 1000 });
    expect(outcome.cratesSaved + (state.events.filter((e) => e.kind === "crate-taken").length)).toBe(1);
  });

  it("is deterministic: replaying the tap log gives the same night", () => {
    const ctx = nightContext(level(), design());
    const log: LoggedAction[] = [
      { step: 10, action: { kind: "load", loadId: "l1", on: false } },
      { step: 30, action: { kind: "load", loadId: "l1", on: true } },
      { step: 450, action: { kind: "breaker", breakerId: C2, on: false } },
    ];
    let manual = startNight(ctx, 42);
    while (!manual.ended) {
      const step = manual.step;
      manual = stepNight(ctx, manual, log.filter((entry) => entry.step === step).map((entry) => entry.action));
    }
    expect(runNight(ctx, 42, log)).toEqual(manual);
  });

  it("ignores actions on unknown breakers or loads", () => {
    const ctx = nightContext(level(), design());
    const state = advance(ctx, startNight(ctx, 1), STEP_S, [
      { kind: "breaker", breakerId: "nope", on: false },
      { kind: "load", loadId: "ghost", on: false },
    ]);
    expect(state.breakers).toEqual({ main: "on", [C1]: "on", [C2]: "on" });
  });
});

describe("campaign nights (PD10b)", () => {
  const twoNights = (): Level => ({
    ...level(),
    nights: [...level().nights, { duration_s: 45, waves: [{ at_s: 5, kind: "cable-biter", count: 2 }] }],
  });

  it("plays the chosen night's waves with the level's shared rules", () => {
    const ctx = nightContext(twoNights(), design(), { night: 1 });
    expect(ctx.night.duration_s).toBe(45);
    expect(ctx.night.waves).toEqual([{ at_s: 5, kind: "cable-biter", count: 2 }]);
    expect(ctx.night.storeHealth).toBe(50);
    expect(nightContext(twoNights(), design()).night.duration_s).toBe(30);
  });

  it("throws for a night the level does not have", () => {
    expect(() => nightContext(twoNights(), design(), { night: 2 })).toThrow(/night 3/);
  });

  it("starts with the crates left from the night before", () => {
    const ctx = nightContext(twoNights(), design(), { night: 1, crates: [] });
    expect(startNight(ctx, 1).crates).toEqual([]);
    expect(nightOutcome(ctx, startNight(ctx, 1)).cratesTotal).toBe(0);
  });

  it("runs a design above the start budget (later days are paid from the wallet), but no broken one", () => {
    const poor: Level = { ...level(), economy: { ...level().economy, startBudget: 1 } };
    expect(() => nightContext(poor, design())).not.toThrow();
    const broken = design();
    broken.cables[0]!.circuitId = "nope";
    expect(() => nightContext(level(), broken)).toThrow(/unknown-circuit/);
  });
});
