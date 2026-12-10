import { describe, expect, it } from "vitest";
import type { Design, Level } from "./level.js";
import { balanceReport, carefulPlayer, checkBalance, threatOf } from "./balance.js";
import { circuitBreakerId, playableLevel } from "./level.js";
import { nightContext, startNight } from "./sim.js";

/*
 * Every number here is made up for the tests (job spec and game-only data,
 * docs/POWER_DEFENCE.md §3, §7.4c).
 *
 * The yard (8 x 8, 5 m per cell): the store (3,3)-(4,4) holds the board at (3,4).
 * Day 1: lamp l1 (3,1) on c1, heat tower t1 (6,4) on c2; cost 10 + 10 + 5 + 15 + 3 + 3 = 46.
 * Day 2 adds lamp l2 (1,4) on c1 through k3, 2 steps: 5 + 2 = 7.
 * The store is strong and crates pay nothing, so every night is survived and
 * income is the night pay alone.
 */
function day1(): Design {
  return {
    circuits: [
      { id: "c1", breakerOptionId: "b10" },
      { id: "c2", breakerOptionId: "b10" },
    ],
    loads: [
      { id: "l1", optionId: "lamp", cell: [3, 1] },
      { id: "t1", optionId: "tower", cell: [6, 4] },
    ],
    boxes: [],
    cables: [
      { id: "k1", circuitId: "c1", cableOptionId: "cu-1.5", route: [[3, 4], [3, 1]] },
      { id: "k2", circuitId: "c2", cableOptionId: "cu-1.5", route: [[3, 4], [6, 4]] },
    ],
  };
}

function day2(): Design {
  const design = day1();
  design.loads.push({ id: "l2", optionId: "lamp", cell: [1, 4] });
  design.cables.push({ id: "k3", circuitId: "c1", cableOptionId: "cu-1.5", route: [[3, 4], [1, 4]] });
  return design;
}

const level = (): Level => ({
  id: "balance-test",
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
    { id: "lamp", kind: "lamp", power_W: 230, cost: 5 },
    { id: "tower", kind: "heat-tower", power_W: 690, cost: 15 },
  ],
  structures: [{ id: "store", kind: "store", from: [3, 3], to: [4, 4] }],
  crates: [[1, 6]],
  newParts: [],
  junctionBox: { cost: 2 },
  economy: { startBudget: 100, nightPay: 10, crateValue: 0, cleanBonus: 0, refundRate: 0.5 },
  referenceCampaign: [day1(), day2()],
  night: {
    overloadTripDelay_s: 2,
    storeHealth: 1000,
    zombies: {
      walker: { health: 10, speed_cellsPerS: 1, damagePerS: 5, carryTime_s: 1 },
      "cable-biter": { health: 6, speed_cellsPerS: 1, damagePerS: 5, biteTime_s: 1 },
    },
    lamp: { radius_cells: 2 },
    turrets: { tower: { range_cells: 3, damagePerS: 10 } },
  },
  nights: [
    { duration_s: 30, waves: [{ at_s: 5, kind: "walker", count: 3 }] },
    { duration_s: 30, waves: [{ at_s: 5, kind: "walker", count: 4 }] },
  ],
});

const SEEDS = [1, 2];
const codes = (issues: { code: string }[]) => issues.map((issue) => issue.code);

describe("threat", () => {
  it("is the total health of the night's zombies", () => {
    expect(threatOf(level(), 0)).toBe(30);
    const mixed = level();
    mixed.nights[1]!.waves.push({ at_s: 10, kind: "cable-biter", count: 2 });
    expect(threatOf(mixed, 1)).toBe(52);
  });
});

describe("balance report", () => {
  it("per night: threat and growth, defence, planned extension, the seeds' runs and income", () => {
    const report = balanceReport(level(), SEEDS);
    expect(report).toHaveLength(2);
    expect(report[0]).toMatchObject({ night: 0, threat: 30, threatGrowth: null, defence: 10, planned: 46, meanIncome: 10 });
    expect(report[0]!.incomeToNext).toBeCloseTo(10 / 7, 12);
    expect(report[1]).toMatchObject({ night: 1, threat: 40, defence: 10, planned: 7, meanIncome: 10, incomeToNext: null });
    expect(report[1]!.threatGrowth).toBeCloseTo(4 / 3, 12);
    expect(report[0]!.seeds.map((run) => [run.seed, run.wallet, run.survived])).toEqual([
      [1, 100, true],
      [2, 100, true],
    ]);
    // 100 − 46 + 10
    expect(report[1]!.seeds.map((run) => run.wallet)).toEqual([64, 64]);
  });

  it("tells whether the day before's design would have held the night unchanged", () => {
    const report = balanceReport(level(), SEEDS);
    expect(report[0]!.seeds.every((run) => run.previousSurvives === null)).toBe(true);
    expect(report[1]!.seeds.every((run) => run.previousSurvives === true)).toBe(true);
  });
});

describe("balance rules", () => {
  it("a balanced level has no errors; a night the day before's design holds is a warning", () => {
    const { errors, warnings } = checkBalance(level(), SEEDS);
    expect(errors).toEqual([]);
    expect(warnings).toEqual([{ code: "balance-no-growth", detail: "night 2: the day-1 design holds it unchanged" }]);
  });

  it("rule 1: each night clearly harder, never a cliff", () => {
    const flat = level();
    flat.nights[1]!.waves[0]!.count = 3;
    expect(checkBalance(flat, SEEDS).errors).toContainEqual({ code: "balance-threat-growth", detail: "night 2: ×1.00" });
    const cliff = level();
    cliff.nights[1]!.waves[0]!.count = 6;
    expect(checkBalance(cliff, SEEDS).errors).toContainEqual({ code: "balance-threat-growth", detail: "night 2: ×2.00" });
  });

  it("rule 2: income in step with what the next day adds", () => {
    const rich = level();
    rich.economy.nightPay = 50;
    expect(checkBalance(rich, SEEDS).errors).toContainEqual({ code: "balance-income", detail: "night 1: income ×7.14 of the next day's 7" });
    const poor = level();
    poor.economy.nightPay = 5;
    expect(codes(checkBalance(poor, SEEDS).errors)).toEqual(["balance-income"]);
  });

  it("rule 4: every reference day affordable on every seed", () => {
    const broke = level();
    broke.economy = { ...broke.economy, startBudget: 46, nightPay: 0 };
    expect(checkBalance(broke, SEEDS).errors).toContainEqual({ code: "balance-unaffordable", detail: "day 2, seed 1: 7 > 0" });
  });

  it("rule 4: every reference night survived on every seed", () => {
    const weak = level();
    weak.night!.storeHealth = 1;
    weak.night!.zombies.walker!.speed_cellsPerS = 5;
    weak.nights[0]!.waves[0]!.count = 10;
    weak.nights[1]!.waves[0]!.count = 13;
    expect(checkBalance(weak, SEEDS).errors).toContainEqual({ code: "balance-night-lost", detail: "night 1, seed 1" });
  });

  it("a level without nights has nothing to balance", () => {
    expect(checkBalance({ ...level(), night: undefined, nights: [], referenceCampaign: [day1()] }, SEEDS)).toEqual({
      errors: [],
      warnings: [],
    });
  });
});

describe("the careful player the balance plays with", () => {
  const ctx = () => nightContext(playableLevel(level()), day1());
  const C1 = circuitBreakerId("c1");
  const C2 = circuitBreakerId("c2");

  it("does nothing while everything is on", () => {
    expect(carefulPlayer(ctx(), startNight(ctx(), 1))).toEqual([]);
  });

  it("after a bite: switches the bitten circuit off, then turns the main breaker back on", () => {
    const state = startNight(ctx(), 1);
    const bitten = {
      ...state,
      breakers: { ...state.breakers, main: "tripped" as const, [C1]: "tripped" as const },
      damage: [{ cableId: "k1", position: 0.5, cell: [3, 2] as [number, number] }],
    };
    expect(carefulPlayer(ctx(), bitten)).toEqual([
      { kind: "breaker", breakerId: C1, on: false },
      { kind: "breaker", breakerId: "main", on: true },
    ]);
  });

  it("resets a circuit that tripped without a bite", () => {
    const state = startNight(ctx(), 1);
    expect(carefulPlayer(ctx(), { ...state, breakers: { ...state.breakers, [C2]: "tripped" } })).toEqual([
      { kind: "breaker", breakerId: C2, on: true },
    ]);
  });

  it("leaves a bitten circuit it already switched off alone", () => {
    const state = startNight(ctx(), 1);
    const off = {
      ...state,
      breakers: { ...state.breakers, [C1]: "off" as const },
      damage: [{ cableId: "k1", position: 0.5, cell: [3, 2] as [number, number] }],
    };
    expect(carefulPlayer(ctx(), off)).toEqual([]);
  });
});
