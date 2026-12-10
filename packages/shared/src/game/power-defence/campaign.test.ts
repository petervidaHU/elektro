import { describe, expect, it } from "vitest";
import { designCost, economySchema, playableLevel, type Design, type Economy, type Level } from "./level.js";
import type { NightEvent, NightState } from "./sim.js";
import {
  afterNight,
  dayCost,
  damagedCableIssues,
  nightIncome,
  partPrices,
  startCampaign,
  type CampaignDay,
} from "./campaign.js";

/*
 * Prices and economy numbers are made up for the tests (game-only, docs/POWER_DEFENCE.md §3, §7.4c).
 *
 * Prices: breaker b10 10, b16 14; lamp 5, heat tower 15; box 3; cable 1 (1,5 mm²) or 2 (2,5 mm²) per grid step.
 */
const level = (): Level => ({
  id: "campaign-test",
  tier: 1,
  topics: ["ohms-law"],
  requiresTables: [],
  grid: { width: 8, height: 8, cellLength_m: 5 },
  board: { cell: [3, 4], slots: 4 },
  supply: {
    nominalVoltage_V: 230,
    loopImpedance_ohm: 0.4,
    mainBreaker: { id: "main", rating_A: 25, overloadTripCurrent_A: 30, instantTripCurrent_A: 500 },
  },
  breakerOptions: [
    { id: "b10", rating_A: 10, overloadTripCurrent_A: 13, instantTripCurrent_A: 50, cost: 10 },
    { id: "b16", rating_A: 16, overloadTripCurrent_A: 20, instantTripCurrent_A: 80, cost: 14 },
  ],
  cableOptions: [
    { id: "cu-1.5", material: "copper", crossSection_mm2: 1.5, costPerCell: 1 },
    { id: "cu-2.5", material: "copper", crossSection_mm2: 2.5, costPerCell: 2 },
  ],
  loadOptions: [
    { id: "lamp", kind: "lamp", power_W: 115, cost: 5 },
    { id: "tower", kind: "heat-tower", power_W: 690, cost: 15 },
  ],
  structures: [{ id: "store", kind: "store", from: [3, 3], to: [4, 4] }],
  crates: [
    [1, 6],
    [2, 6],
    [6, 6],
  ],
  newParts: [],
  junctionBox: { cost: 3 },
  economy: { startBudget: 100, nightPay: 0, crateValue: 0, cleanBonus: 0, refundRate: 0.5 },
  referenceCampaign: [day1()],
  nights: [],
});

const economy: Economy = { startBudget: 100, nightPay: 25, crateValue: 5, cleanBonus: 10, refundRate: 0.5 };

/** Day 1: lamp l1 on c1 (k1, 3 steps), tower t1 on c2 (k2, 3 steps). Cost 10 + 10 + 5 + 15 + 3 + 3 = 46. */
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

const empty: Design = { circuits: [], loads: [], boxes: [], cables: [] };

function nightState(over: Partial<NightState> = {}): NightState {
  return {
    step: 0,
    spawnPlan: [],
    spawned: 0,
    wavesAnnounced: 0,
    zombies: [],
    nextZombieId: 0,
    crates: [
      [1, 6],
      [2, 6],
      [6, 6],
    ],
    storeHealth: 50,
    breakers: {},
    overload_s: {},
    loadsOff: [],
    damage: [],
    power: {},
    current: {},
    killed: 0,
    firing: {},
    events: [],
    ended: "dawn",
    ...over,
  };
}

const overloadTrip: NightEvent = { t_s: 10, kind: "trip", breakerId: "c2:mcb", cause: "overload" };
const shortCircuitTrip: NightEvent = { t_s: 12, kind: "trip", breakerId: "c1:mcb", cause: "short-circuit" };

describe("economy schema", () => {
  it("accepts the tier-1 defaults", () => {
    expect(economySchema.parse({ startBudget: 120, nightPay: 25, crateValue: 5, cleanBonus: 10, refundRate: 0.5 })).toBeTruthy();
  });
  it("rejects a refund rate above 1 and negative money", () => {
    expect(economySchema.safeParse({ ...economy, refundRate: 1.2 }).success).toBe(false);
    expect(economySchema.safeParse({ ...economy, nightPay: -1 }).success).toBe(false);
  });
});

describe("part prices", () => {
  it("prices every part, and the sum is the design's cost", () => {
    const playable = playableLevel(level());
    const prices = partPrices(playable, day1());
    expect(Object.fromEntries(prices)).toEqual({ c1: 10, c2: 10, l1: 5, t1: 15, k1: 3, k2: 3 });
    expect([...prices.values()].reduce((a, b) => a + b, 0)).toBe(designCost(playable, day1()));
  });
});

describe("campaign start", () => {
  it("night 0 with the start budget, nothing owned, no damage, the level's crates", () => {
    const day = startCampaign(playableLevel(level()), economy);
    expect(day).toEqual({ night: 0, wallet: 100, owned: empty, damagedCableIds: [], crates: level().crates });
  });
});

describe("day cost against the owned design", () => {
  const playable = playableLevel(level());

  it("day 1: everything is new", () => {
    const cost = dayCost(playable, economy, { owned: empty, damagedCableIds: [] }, day1());
    expect(cost).toMatchObject({ spent: 46, refund: 0, net: 46 });
    expect(cost.newPartIds.sort()).toEqual(["c1", "c2", "k1", "k2", "l1", "t1"]);
    expect(cost.removedPartIds).toEqual([]);
  });

  it("unchanged parts are free; only added parts are paid", () => {
    const design = day1();
    design.loads.push({ id: "t2", optionId: "tower", cell: [6, 1] });
    design.circuits.push({ id: "c3", breakerOptionId: "b16" });
    design.cables.push({ id: "k3", circuitId: "c3", cableOptionId: "cu-2.5", route: [[3, 4], [6, 4]] });
    const cost = dayCost(playable, economy, { owned: day1(), damagedCableIds: [] }, design);
    // tower 15 + b16 14 + 3 steps × 2
    expect(cost).toMatchObject({ spent: 35, refund: 0, net: 35, newPartIds: ["c3", "t2", "k3"], removedPartIds: [] });
  });

  it("removing an owned part refunds the refund rate, rounded down per part", () => {
    const design = day1();
    design.loads = design.loads.filter((load) => load.id !== "t1");
    design.cables = design.cables.filter((cable) => cable.id !== "k2");
    const cost = dayCost(playable, economy, { owned: day1(), damagedCableIds: [] }, design);
    // tower 15 -> 7, cable 3 -> 1
    expect(cost).toMatchObject({ spent: 0, refund: 8, net: -8, removedPartIds: ["t1", "k2"] });
  });

  it("a changed part (moved, rerouted, other option) counts as removed and bought again", () => {
    const design = day1();
    design.loads[0] = { id: "l1", optionId: "lamp", cell: [2, 1] };
    design.circuits[1] = { id: "c2", breakerOptionId: "b16" };
    const cost = dayCost(playable, economy, { owned: day1(), damagedCableIds: [] }, design);
    // new: lamp 5 + b16 14; refund: lamp 2 + b10 5
    expect(cost).toMatchObject({ spent: 19, refund: 7, net: 12 });
    expect(cost.newPartIds.sort()).toEqual(["c2", "l1"]);
    expect(cost.removedPartIds.sort()).toEqual(["c2", "l1"]);
  });

  it("rewiring a box's connectors is free", () => {
    const owned: Design = { ...day1(), boxes: [{ id: "x1", cell: [3, 2], connectors: [] }] };
    const design: Design = {
      ...day1(),
      boxes: [{ id: "x1", cell: [3, 2], connectors: [{ wires: [{ cableId: "k1", conductor: "L" }] }] }],
    };
    expect(dayCost(playable, economy, { owned, damagedCableIds: [] }, design)).toMatchObject({ spent: 0, refund: 0, net: 0 });
  });

  it("a damaged cable refunds nothing when removed", () => {
    const design = day1();
    design.cables = design.cables.filter((cable) => cable.id !== "k2");
    const cost = dayCost(playable, economy, { owned: day1(), damagedCableIds: ["k2"] }, design);
    expect(cost).toMatchObject({ refund: 0, removedPartIds: ["k2"] });
  });

  it("replacing a damaged cable pays the cable again", () => {
    const design = day1();
    design.cables[1] = { id: "k2b", circuitId: "c2", cableOptionId: "cu-1.5", route: [[3, 4], [6, 4]] };
    const cost = dayCost(playable, economy, { owned: day1(), damagedCableIds: ["k2"] }, design);
    expect(cost).toMatchObject({ spent: 3, refund: 0, net: 3 });
  });
});

describe("damaged cables", () => {
  it("a damaged cable kept as it was blocks power-on", () => {
    expect(damagedCableIssues({ owned: day1(), damagedCableIds: ["k2"] }, day1())).toEqual([{ code: "cable-damaged", id: "k2" }]);
  });
  it("a removed or relaid damaged cable does not", () => {
    const relaid = day1();
    relaid.cables[1] = { ...relaid.cables[1]!, cableOptionId: "cu-2.5" };
    expect(damagedCableIssues({ owned: day1(), damagedCableIds: ["k2"] }, relaid)).toEqual([]);
    const removed = { ...day1(), cables: day1().cables.slice(0, 1) };
    expect(damagedCableIssues({ owned: day1(), damagedCableIds: ["k2"] }, removed)).toEqual([]);
  });
});

describe("income after a night", () => {
  it("night pay + saved crates × value + clean bonus", () => {
    expect(nightIncome(economy, nightState())).toEqual({ nightPay: 25, cratesSaved: 3, cratePay: 15, cleanBonus: 10, total: 50 });
  });

  it("an overload trip loses the clean bonus", () => {
    expect(nightIncome(economy, nightState({ events: [overloadTrip] }))).toMatchObject({ cleanBonus: 0, total: 40 });
  });

  it("a short-circuit trip keeps it: the protection did its job", () => {
    expect(nightIncome(economy, nightState({ events: [shortCircuitTrip] }))).toMatchObject({ cleanBonus: 10, total: 50 });
  });

  it("lost crates pay nothing", () => {
    expect(nightIncome(economy, nightState({ crates: [[6, 6]] }))).toMatchObject({ cratesSaved: 1, cratePay: 5, total: 40 });
  });

  it("a lost night earns nothing", () => {
    expect(nightIncome(economy, nightState({ ended: "store-destroyed" })).total).toBe(0);
  });
});

describe("after the night", () => {
  const playable = playableLevel(level());
  const morning = (): CampaignDay => startCampaign(playable, economy);

  it("survived: the next day with the new wallet, the design owned, bitten cables damaged, lost crates gone", () => {
    const state = nightState({
      crates: [[6, 6]],
      damage: [
        { cableId: "k2", position: 0.5, cell: [5, 4] },
        { cableId: "k2", position: 0.8, cell: [6, 4] },
      ],
    });
    const result = afterNight(playable, economy, 5, morning(), day1(), state);
    // 100 − 46 + (25 + 5 + 10)
    expect(result.status).toBe("active");
    expect(result.income.total).toBe(40);
    expect(result.next).toEqual({ night: 1, wallet: 94, owned: day1(), damagedCableIds: ["k2"], crates: [[6, 6]] });
  });

  it("refunds count into the wallet", () => {
    const yesterday: CampaignDay = { night: 1, wallet: 20, owned: day1(), damagedCableIds: [], crates: [[6, 6]] };
    const design = { ...day1(), loads: day1().loads.slice(0, 1), cables: day1().cables.slice(0, 1) };
    // 20 + 8 refund + (25 + 5 + 10)
    expect(afterNight(playable, economy, 5, yesterday, design, nightState({ crates: [[6, 6]] })).next?.wallet).toBe(68);
  });

  it("the last night survived wins the campaign", () => {
    const last: CampaignDay = { ...morning(), night: 4 };
    const result = afterNight(playable, economy, 5, last, day1(), nightState());
    expect(result.status).toBe("won");
    expect(result.next).toBeNull();
    // 100 − 46 + (25 + 15 + 10), kept on the last night
    expect(result.dawn).toEqual({ night: 4, wallet: 104, owned: day1(), damagedCableIds: [], crates: level().crates });
  });

  it("lost: the retry starts from the same morning", () => {
    const day: CampaignDay = { night: 2, wallet: 61, owned: day1(), damagedCableIds: ["k1"], crates: [[1, 6]] };
    const result = afterNight(playable, economy, 5, day, day1(), nightState({ ended: "store-destroyed" }));
    expect(result.status).toBe("lost");
    expect(result.income.total).toBe(0);
    expect(result.next).toEqual(day);
    expect(result.dawn).toEqual(day);
  });

  it("refuses a design the wallet cannot pay", () => {
    const poor: CampaignDay = { ...morning(), wallet: 10 };
    expect(() => afterNight(playable, economy, 5, poor, day1(), nightState())).toThrow(/wallet/);
  });

  it("refuses a night that has not ended", () => {
    expect(() => afterNight(playable, economy, 5, morning(), day1(), nightState({ ended: false }))).toThrow(/ended/);
  });
});
