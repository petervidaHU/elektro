import { afterEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { powerDefence, type ListedTableState } from "@elektro/shared";
import { as, buildTestApp } from "../test/test-app.js";
import type { CampaignRecord, GameRunRecord, GameRunRepository, NewGameRun } from "../game/repository.js";
import { gameRoutes } from "./game.js";

/*
 * Power-defence levels (docs/POWER_DEFENCE.md §7.2-7.3): login required;
 * unreviewed levels follow the admin's draft setting (Q32); levels whose
 * tables are not verified are locked for students ("Hamarosan").
 * Device data below is made up for the test (job spec).
 */
const base: powerDefence.Level = {
  id: "open",
  tier: 1,
  topics: ["ohms-law", "power-and-energy"],
  requiresTables: [],
  grid: { width: 6, height: 6, cellLength_m: 5 },
  board: { cell: [0, 5], slots: 2 },
  supply: {
    nominalVoltage_V: 230,
    loopImpedance_ohm: 0.4,
    mainBreaker: { id: "main", rating_A: 25, overloadTripCurrent_A: 30, instantTripCurrent_A: 250 },
  },
  breakerOptions: [{ id: "b1", rating_A: 10, overloadTripCurrent_A: 13, instantTripCurrent_A: 50, cost: 5 }],
  cableOptions: [{ id: "cu-1.5", material: "copper", crossSection_mm2: 1.5, costPerCell: 1 }],
  loadOptions: [{ id: "lamp-230", kind: "lamp", power_W: 230, cost: 0 }],
  structures: [{ id: "store", kind: "store", from: [0, 5], to: [1, 5] }],
  crates: [],
  newParts: [],
  junctionBox: { cost: 2 },
  economy: { startBudget: 50, nightPay: 0, crateValue: 0, cleanBonus: 0, refundRate: 0.5 },
  referenceCampaign: [
    {
      circuits: [{ id: "c1", breakerOptionId: "b1" }],
      loads: [{ id: "l1", optionId: "lamp-230", cell: [0, 1] }],
      boxes: [],
      cables: [{ id: "k1", circuitId: "c1", cableOptionId: "cu-1.5", route: [[0, 5], [0, 1]] }],
    },
  ],
  nights: [],
};
const reference = base.referenceCampaign[0]!;
const unreviewed: powerDefence.Level = { ...base, id: "unreviewed", verify: ["check the breaker"] };
/** A short night (game-only numbers made up for the test). */
const nightly: powerDefence.Level = {
  ...base,
  id: "nightly",
  nights: [{ duration_s: 3, waves: [{ at_s: 0.5, kind: "walker", count: 2 }] }],
  night: {
    overloadTripDelay_s: 1,
    storeHealth: 20,
    zombies: { walker: { health: 5, speed_cellsPerS: 1, damagePerS: 1 } },
    lamp: { radius_cells: 2 },
    turrets: { "heat-tower-690": { range_cells: 3, damagePerS: 10 } },
  },
};
/**
 * A two-night campaign (PD10c). The reference costs 9 (breaker 5 + 4 cable
 * steps) and is all the start budget; each survived night pays 10.
 */
const campaignLevel: powerDefence.Level = {
  ...nightly,
  id: "campaign",
  nights: [nightly.nights[0]!, nightly.nights[0]!],
  referenceCampaign: [reference, reference],
  economy: { startBudget: 9, nightPay: 10, crateValue: 0, cleanBonus: 0, refundRate: 0.5 },
};
/** A campaign the store cannot survive: fast, hard-hitting walkers and no turret. */
const doomed: powerDefence.Level = {
  ...campaignLevel,
  id: "doomed",
  night: { ...nightly.night!, storeHealth: 1, zombies: { walker: { health: 5, speed_cellsPerS: 10, damagePerS: 100 } } },
};
const locked: powerDefence.Level = {
  ...base,
  id: "locked",
  tier: 3,
  requiresTables: ["current-carrying-capacity", "mcb-trip-characteristics"],
};

let app: FastifyInstance;
afterEach(async () => app.close());

/** In-memory runs; `saved` keeps what the route asked to store (run + practice attempt). */
let saved: NewGameRun[];
/** In-memory campaigns, open to the tests (PD10c). */
let campaigns: CampaignRecord[];

const memoryRuns = (): GameRunRepository => {
  const runs: GameRunRecord[] = [];
  return {
    async saveRun(input) {
      saved.push(input);
      const run: GameRunRecord = {
        id: `00000000-0000-4000-8000-${String(runs.length + 1).padStart(12, "0")}`,
        createdAt: new Date(),
        night: null,
        ...input,
        seed: input.seed ?? null,
        campaignId: input.campaignId ?? null,
        nightIndex: input.nightIndex ?? null,
      };
      runs.push(run);
      return run;
    },
    async findRun(id) {
      return runs.find((run) => run.id === id) ?? null;
    },
    async saveNight(id, night) {
      const run = runs.find((item) => item.id === id);
      if (!run || run.night) return false;
      run.night = night;
      return true;
    },
    async createCampaign({ userId, levelId, day }) {
      for (const campaign of campaigns) {
        if (campaign.userId === userId && campaign.levelId === levelId && campaign.status === "active") campaign.status = "abandoned";
      }
      const campaign: CampaignRecord = {
        id: `00000000-0000-4000-9000-${String(campaigns.length + 1).padStart(12, "0")}`,
        userId,
        levelId,
        status: "active",
        day,
        retries: 0,
        createdAt: new Date(),
        finishedAt: null,
      };
      campaigns.push(campaign);
      return campaign;
    },
    async findCampaign(id) {
      return campaigns.find((campaign) => campaign.id === id) ?? null;
    },
    async findActiveCampaign(userId, levelId) {
      return campaigns.find((c) => c.userId === userId && c.levelId === levelId && c.status === "active") ?? null;
    },
    async saveCampaignNight(update) {
      const run = runs.find((item) => item.id === update.runId);
      const campaign = campaigns.find((item) => item.id === update.campaignId);
      if (!run || run.night || !campaign || campaign.status !== "active" || campaign.day.night !== update.fromNight) return false;
      run.night = update.night;
      campaign.day = update.day;
      campaign.status = update.status;
      if (update.lost) campaign.retries += 1;
      if (update.status === "won") campaign.finishedAt = new Date();
      return true;
    },
  };
};

async function setup(draftsVisible = false, tables: ListedTableState[] = [], extra: powerDefence.Level[] = []) {
  saved = [];
  campaigns = [];
  app = await buildTestApp(gameRoutes, {
    levels: () => [locked, unreviewed, base, nightly, ...extra],
    draftsVisible: async () => draftsVisible,
    tableStates: async () => tables,
    runs: memoryRuns(),
  });
}

const student = as("anna", "student");
const teacher = as("tanar", "teacher");
const admin = as("admin", "admin");

const list = async (headers?: Record<string, string>) =>
  app.inject({ method: "GET", url: "/game/power-defence/levels", ...(headers && { headers }) });
const one = async (id: string, headers?: Record<string, string>) =>
  app.inject({ method: "GET", url: `/game/power-defence/levels/${id}`, ...(headers && { headers }) });

describe("GET /game/power-defence/levels", () => {
  it("requires a login", async () => {
    await setup();
    expect((await list()).statusCode).toBe(401);
    expect((await one("open")).statusCode).toBe(401);
  });

  it("shows a student reviewed levels, locked ones without what is missing, ordered by tier", async () => {
    await setup();
    const body = (await list(student)).json() as { levels: { id: string; locked: boolean; unmet: string[] }[] };
    expect(body.levels).toEqual([
      { id: "nightly", tier: 1, topics: ["ohms-law", "power-and-energy"], locked: false, unreviewed: false, unmet: [] },
      { id: "open", tier: 1, topics: ["ohms-law", "power-and-energy"], locked: false, unreviewed: false, unmet: [] },
      { id: "locked", tier: 3, topics: ["ohms-law", "power-and-energy"], locked: true, unreviewed: false, unmet: [] },
    ]);
  });

  it("shows a student unreviewed levels when the admin allows drafts", async () => {
    await setup(true);
    const body = (await list(student)).json() as { levels: { id: string }[] };
    expect(body.levels.map((level) => level.id)).toEqual(["nightly", "open", "unreviewed", "locked"]);
  });

  it.each([["teacher", teacher], ["admin", admin]])("shows a %s every level and what a locked one waits for", async (_role, headers) => {
    await setup(false, [{ key: "current-carrying-capacity", latest: { status: "verified" }, liveVersion: 1 }]);
    const body = (await list(headers)).json() as { levels: { id: string; unmet: string[] }[] };
    expect(body.levels.map((level) => level.id)).toEqual(["nightly", "open", "unreviewed", "locked"]);
    expect(body.levels[3]!.unmet).toEqual(["mcb-trip-characteristics"]);
  });
});

describe("GET /game/power-defence/levels/:levelId", () => {
  it("gives a student the playable level without the answer key or review notes", async () => {
    await setup(true);
    const response = await one("unreviewed", student);
    expect(response.statusCode).toBe(200);
    const body = response.json() as { level: Record<string, unknown>; unreviewed: boolean };
    expect(body.level.id).toBe("unreviewed");
    expect(body.level).not.toHaveProperty("referenceCampaign");
    expect(body.level).not.toHaveProperty("verify");
    expect(body.unreviewed).toBe(true);
  });

  it("hides unreviewed and locked levels from a student", async () => {
    await setup();
    expect((await one("unreviewed", student)).statusCode).toBe(404);
    expect((await one("locked", student)).statusCode).toBe(404);
    expect((await one("nope", student)).statusCode).toBe(404);
  });

  it("lets a teacher open unreviewed and locked levels", async () => {
    await setup();
    expect((await one("unreviewed", teacher)).statusCode).toBe(200);
    const response = await one("locked", teacher);
    expect(response.statusCode).toBe(200);
    expect((response.json() as { locked: boolean }).locked).toBe(true);
  });
});

describe("POST /game/runs (power-on)", () => {
  const design = reference;
  const post = async (body: unknown, headers?: Record<string, string>) =>
    app.inject({ method: "POST", url: "/game/runs", payload: body as object, ...(headers && { headers }) });

  it("requires a login", async () => {
    await setup();
    expect((await post({ levelId: "open", design })).statusCode).toBe(401);
    expect(saved).toEqual([]);
  });

  it("stores a student's run with the power-on summary the server worked out", async () => {
    await setup();
    const response = await post({ levelId: "open", design }, student);
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ runId: expect.any(String), night: false });
    expect(saved).toHaveLength(1);
    expect(saved[0]).toMatchObject({
      userId: "anna",
      levelId: "open",
      topicId: "ohms-law",
      design,
      result: { powerOn: { mainOverloaded: false, overloadedCircuitIds: [], loadsOverLimit: [] } },
    });
  });

  it("ignores any outcome the client sends", async () => {
    await setup();
    await post({ levelId: "open", design, result: { powerOn: { mainOverloaded: true } } }, student);
    expect(saved[0]!.result.powerOn.mainOverloaded).toBe(false);
  });

  it("refuses a design that is not ready to power on, and stores nothing", async () => {
    await setup();
    const response = await post({ levelId: "open", design: { ...design, cables: [] } }, student);
    expect(response.statusCode).toBe(400);
    expect(response.json()).toEqual({ code: "GAME_DESIGN_NOT_READY" });
    expect(saved).toEqual([]);
  });

  it("refuses a malformed body", async () => {
    await setup();
    expect((await post({ levelId: "open", design: { circuits: "x" } }, student)).statusCode).toBe(400);
    expect(saved).toEqual([]);
  });

  it("hides unreviewed and locked levels from a student", async () => {
    await setup();
    expect((await post({ levelId: "unreviewed", design }, student)).statusCode).toBe(404);
    expect((await post({ levelId: "locked", design }, student)).statusCode).toBe(404);
    expect((await post({ levelId: "nope", design }, student)).statusCode).toBe(404);
  });

  it.each([["teacher", teacher], ["admin", admin]])("lets a %s play an unreviewed level for their own record", async (_role, headers) => {
    await setup();
    expect((await post({ levelId: "unreviewed", design }, headers)).statusCode).toBe(200);
    expect(saved[0]!.userId).toBe(headers["x-test-user"]!.split(":")[0]);
  });
});

describe("GET /game/runs/:runId", () => {
  const get = async (id: string, headers?: Record<string, string>) =>
    app.inject({ method: "GET", url: `/game/runs/${id}`, ...(headers && { headers }) });

  async function played() {
    await setup();
    const response = await app.inject({
      method: "POST",
      url: "/game/runs",
      payload: { levelId: "open", design: reference },
      headers: student,
    });
    return (response.json() as { runId: string }).runId;
  }

  it("requires a login", async () => {
    const id = await played();
    expect((await get(id)).statusCode).toBe(401);
  });

  it("shows the player their run with the stored power-on summary", async () => {
    const id = await played();
    const response = await get(id, student);
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      run: {
        id,
        levelId: "open",
        userId: "anna",
        loads: [{ id: "l1", kind: "lamp" }],
        result: { powerOn: { mainOverloaded: false } },
      },
    });
  });

  it("hides another student's run", async () => {
    const id = await played();
    expect((await get(id, as("bela", "student"))).statusCode).toBe(404);
    expect((await get("not-a-uuid", student)).statusCode).toBe(404);
  });

  it.each([["teacher", teacher], ["admin", admin]])("lets a %s see a student's run", async (_role, headers) => {
    const id = await played();
    expect((await get(id, headers)).statusCode).toBe(200);
  });
});

describe("POST /game/runs/:runId/night (PD4)", () => {
  const night = async (id: string, payload: unknown, headers?: Record<string, string>) =>
    app.inject({ method: "POST", url: `/game/runs/${id}/night`, payload: payload as object, ...(headers && { headers }) });
  const getRun = async (id: string, headers: Record<string, string>) =>
    (await app.inject({ method: "GET", url: `/game/runs/${id}`, headers })).json() as {
      run: { seed: number | null; hasNight: boolean; night: { outcome: powerDefence.NightOutcome } | null };
    };

  async function played(levelId = "nightly") {
    await setup();
    const response = await app.inject({
      method: "POST",
      url: "/game/runs",
      payload: { levelId, design: reference },
      headers: student,
    });
    return response.json() as { runId: string; night: boolean };
  }

  const log: powerDefence.LoggedAction[] = [{ step: 3, action: { kind: "load", loadId: "l1", on: false } }];

  it("a level with a night gets a seed at power-on; one without does not", async () => {
    const withNight = await played();
    expect(withNight.night).toBe(true);
    expect(typeof saved[0]!.seed).toBe("number");
    const run = await getRun(withNight.runId, student);
    expect(run.run).toMatchObject({ hasNight: true, night: null, seed: saved[0]!.seed, level: { id: "nightly" } });
    expect(run.run).not.toHaveProperty("level.referenceCampaign");

    const without = await played("open");
    expect(without.night).toBe(false);
    expect(saved[0]!.seed ?? null).toBeNull();
  });

  it("requires a login", async () => {
    const { runId } = await played();
    expect((await night(runId, { actions: [] })).statusCode).toBe(401);
  });

  it("replays the tap log on the server and stores the server's outcome, never the client's", async () => {
    const { runId } = await played();
    const response = await night(runId, { actions: log, outcome: { survived: true, cratesSaved: 99 } }, student);
    expect(response.statusCode).toBe(200);

    const ctx = powerDefence.nightContext(nightly, reference);
    const expected = powerDefence.nightOutcome(ctx, powerDefence.runNight(ctx, saved[0]!.seed!, log));
    expect((response.json() as { outcome: powerDefence.NightOutcome }).outcome).toEqual(expected);
    expect((await getRun(runId, student)).run.night).toEqual({ actions: log, outcome: expected });
  });

  it("plays a night once", async () => {
    const { runId } = await played();
    expect((await night(runId, { actions: [] }, student)).statusCode).toBe(200);
    const again = await night(runId, { actions: log }, student);
    expect(again.statusCode).toBe(409);
    expect(again.json()).toEqual({ code: "GAME_NIGHT_DONE" });
  });

  it.each([["another student", as("bela", "student")], ["a teacher", teacher], ["an admin", admin]])(
    "only the player plays their night, not %s",
    async (_who, headers) => {
      const { runId } = await played();
      expect((await night(runId, { actions: [] }, headers)).statusCode).toBe(404);
    },
  );

  it("refuses a level without a night, an unknown run and a malformed log", async () => {
    const { runId } = await played("open");
    const none = await night(runId, { actions: [] }, student);
    expect(none.statusCode).toBe(409);
    expect(none.json()).toEqual({ code: "GAME_NO_NIGHT" });
    expect((await night("00000000-0000-4000-8000-000000000099", { actions: [] }, student)).statusCode).toBe(404);

    const { runId: id } = await played();
    expect((await night(id, { actions: [{ step: -1, action: { kind: "load", loadId: "l1", on: false } }] }, student)).statusCode).toBe(400);
    expect((await night(id, { actions: [{ step: 1, action: { kind: "jump" } }] }, student)).statusCode).toBe(400);
    expect((await night(id, { actions: "x" }, student)).statusCode).toBe(400);
  });
});

describe("campaigns (PD10c)", () => {
  type CampaignView = {
    id: string;
    levelId: string;
    status: string;
    night: number;
    nightCount: number;
    wallet: number;
    damagedCableIds: string[];
    retries: number;
  };
  const start = async (levelId: string, headers?: Record<string, string>) =>
    app.inject({ method: "POST", url: "/game/campaigns", payload: { levelId }, ...(headers && { headers }) });
  const getCampaign = async (id: string, headers?: Record<string, string>) =>
    app.inject({ method: "GET", url: `/game/campaigns/${id}`, ...(headers && { headers }) });
  const powerOn = async (campaignId: string, design: powerDefence.Design, headers = student) =>
    app.inject({ method: "POST", url: "/game/runs", payload: { levelId: "campaign", design, campaignId }, headers });
  const playNight = async (runId: string, headers = student) =>
    app.inject({ method: "POST", url: `/game/runs/${runId}/night`, payload: { actions: [] }, headers });

  async function started(levelId = "campaign") {
    await setup(false, [], [campaignLevel, doomed]);
    const response = await start(levelId, student);
    expect(response.statusCode).toBe(200);
    return (response.json() as { campaign: CampaignView }).campaign;
  }

  /** The reference plus one more circuit: 5 more than the start budget. */
  const dearer = (): powerDefence.Design => ({ ...reference, circuits: [...reference.circuits, { id: "c2", breakerOptionId: "b1" }] });

  it("requires a login", async () => {
    await setup(false, [], [campaignLevel]);
    expect((await start("campaign")).statusCode).toBe(401);
    expect((await getCampaign("00000000-0000-4000-9000-000000000001")).statusCode).toBe(401);
  });

  it("starts on night 1 with the start budget", async () => {
    const campaign = await started();
    expect(campaign).toEqual({
      id: expect.any(String),
      levelId: "campaign",
      status: "active",
      night: 0,
      nightCount: 2,
      wallet: 9,
      damagedCableIds: [],
      retries: 0,
    });
  });

  it("refuses a level the user cannot open, and one without nights", async () => {
    await setup(false, [], [campaignLevel]);
    expect((await start("locked", student)).statusCode).toBe(404);
    expect((await start("nope", student)).statusCode).toBe(404);
    const none = await start("open", student);
    expect(none.statusCode).toBe(409);
    expect(none.json()).toEqual({ code: "GAME_NO_NIGHT" });
  });

  it("starting again abandons the active campaign; the level shows the active one", async () => {
    const first = await started();
    const second = (await start("campaign", student)).json() as { campaign: CampaignView };
    expect(campaigns.map((c) => c.status)).toEqual(["abandoned", "active"]);
    const level = (await one("campaign", student)).json() as { activeCampaignId: string | null };
    expect(level.activeCampaignId).toBe(second.campaign.id);
    expect(level.activeCampaignId).not.toBe(first.id);
    expect(((await one("campaign", as("bela", "student"))).json() as { activeCampaignId: string | null }).activeCampaignId).toBeNull();
  });

  it("the player and teachers read a campaign; another student does not", async () => {
    const campaign = await started();
    expect((await getCampaign(campaign.id, student)).statusCode).toBe(200);
    const read = (await getCampaign(campaign.id, teacher)).json() as { campaign: CampaignView; level: { id: string } | null };
    expect(read.campaign.id).toBe(campaign.id);
    expect(read.level).toMatchObject({ id: "campaign" });
    expect(read.level).not.toHaveProperty("referenceCampaign");
    expect((await getCampaign(campaign.id, as("bela", "student"))).statusCode).toBe(404);
    expect((await getCampaign("x", student)).statusCode).toBe(404);
  });

  it("power-on pays from the wallet: the start budget alone does not decide", async () => {
    const campaign = await started();
    const over = await powerOn(campaign.id, dearer());
    expect(over.statusCode).toBe(400);
    expect(over.json()).toEqual({ code: "GAME_OVER_BUDGET" });

    const ok = await powerOn(campaign.id, reference);
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toEqual({ runId: expect.any(String), night: true });
    expect(saved[0]).toMatchObject({ campaignId: campaign.id, nightIndex: 0, seed: expect.any(Number) });
  });

  it("a survived night pays its income into the wallet as the server works it out", async () => {
    const campaign = await started();
    const { runId } = (await powerOn(campaign.id, reference)).json() as { runId: string };
    const response = await playNight(runId);
    expect(response.statusCode).toBe(200);

    const level = powerDefence.playableLevel(campaignLevel);
    const state = powerDefence.runNight(powerDefence.nightContext(level, reference, { night: 0 }), saved[0]!.seed!, []);
    const expected = powerDefence.afterNight(level, campaignLevel.economy, 2, powerDefence.startCampaign(level, campaignLevel.economy), reference, state);
    const body = response.json() as { outcome: powerDefence.NightOutcome; campaign: CampaignView; income: powerDefence.NightIncome; cost: powerDefence.DayCost };
    expect(body.outcome.survived).toBe(true);
    expect(body.income).toEqual(expected.income);
    expect(body.cost).toEqual(expected.cost);
    expect(body.campaign).toMatchObject({ status: "active", night: 1, wallet: expected.next!.wallet });
    expect(body.campaign.wallet).toBe(10);

    // Stored with the run as it was, so the results and History never recompute money.
    const run = (await app.inject({ method: "GET", url: `/game/runs/${runId}`, headers: student })).json() as {
      run: { campaignId: string; nightIndex: number; night: { campaign: unknown } };
    };
    expect(run.run).toMatchObject({ campaignId: campaign.id, nightIndex: 0 });
    expect(run.run.night.campaign).toEqual({
      status: "active",
      night: 0,
      nightCount: 2,
      income: expected.income,
      cost: expected.cost,
      wallet: 10,
    });
  });

  it("day 2 pays only for the new parts; the last night survived wins", async () => {
    const campaign = await started();
    const first = (await powerOn(campaign.id, reference)).json() as { runId: string };
    await playNight(first.runId);

    // The design costs 14 in all, but only the new circuit (5) is paid from the wallet of 10.
    const second = await powerOn(campaign.id, dearer());
    expect(second.statusCode).toBe(200);
    expect(saved[1]).toMatchObject({ nightIndex: 1 });
    const body = (await playNight((second.json() as { runId: string }).runId)).json() as { campaign: CampaignView };
    // The final wallet: 10 − 5 + 10.
    expect(body.campaign).toMatchObject({ status: "won", night: 1, wallet: 15 });

    const after = await powerOn(campaign.id, dearer());
    expect(after.statusCode).toBe(409);
    expect(after.json()).toEqual({ code: "GAME_CAMPAIGN_DONE" });
  });

  it("a lost night is retried from the same morning", async () => {
    const campaign = await started("doomed");
    const run = await app.inject({ method: "POST", url: "/game/runs", payload: { levelId: "doomed", design: reference, campaignId: campaign.id }, headers: student });
    const body = (await playNight((run.json() as { runId: string }).runId)).json() as { outcome: powerDefence.NightOutcome; campaign: CampaignView };
    expect(body.outcome.survived).toBe(false);
    expect(body.campaign).toMatchObject({ status: "active", night: 0, wallet: 9, retries: 1 });
  });

  it("a cable bitten last night blocks power-on until it is relaid", async () => {
    const campaign = await started();
    campaigns[0]!.day = { ...campaigns[0]!.day, night: 1, owned: reference, damagedCableIds: ["k1"] };
    const blocked = await powerOn(campaign.id, reference);
    expect(blocked.statusCode).toBe(400);
    expect(blocked.json()).toEqual({ code: "GAME_CABLE_DAMAGED" });

    const relaid = { ...reference, cables: [{ ...reference.cables[0]!, id: "k1b" }] };
    expect((await powerOn(campaign.id, relaid)).statusCode).toBe(200);
  });

  it("only one run per night moves the campaign on", async () => {
    const campaign = await started();
    const a = (await powerOn(campaign.id, reference)).json() as { runId: string };
    const b = (await powerOn(campaign.id, reference)).json() as { runId: string };
    expect((await playNight(a.runId)).statusCode).toBe(200);
    const stale = await playNight(b.runId);
    expect(stale.statusCode).toBe(409);
    expect(stale.json()).toEqual({ code: "GAME_CAMPAIGN_STALE" });
  });

  it.each([["another student", as("bela", "student")], ["a teacher", teacher]])(
    "nobody powers on someone else's campaign: %s",
    async (_who, headers) => {
      const campaign = await started();
      expect((await powerOn(campaign.id, reference, headers)).statusCode).toBe(404);
    },
  );

  it("refuses a campaign of another level, an abandoned one, and a malformed id", async () => {
    const campaign = await started();
    const other = await app.inject({ method: "POST", url: "/game/runs", payload: { levelId: "nightly", design: reference, campaignId: campaign.id }, headers: student });
    expect(other.statusCode).toBe(404);
    await start("campaign", student);
    const abandoned = await powerOn(campaign.id, reference);
    expect(abandoned.statusCode).toBe(409);
    expect(abandoned.json()).toEqual({ code: "GAME_CAMPAIGN_DONE" });
    expect((await powerOn("x", reference)).statusCode).toBe(404);
  });
});
