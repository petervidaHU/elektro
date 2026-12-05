import { afterEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { powerDefence, type ListedTableState, type MasteryLevel, type TopicId } from "@elektro/shared";
import { as, buildTestApp } from "../test/test-app.js";
import type { GameRunRecord, GameRunRepository, NewGameRun } from "../game/repository.js";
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
  inventory: [{ optionId: "lamp-230", count: 1 }],
  structures: [{ id: "store", kind: "store", from: [0, 5], to: [1, 5] }],
  crates: [],
  newParts: [],
  junctionBox: { cost: 2 },
  budget: 50,
  prediction: { quantity: "load-current", optionId: "lamp-230" },
  referenceDesign: {
    circuits: [{ id: "c1", breakerOptionId: "b1" }],
    loads: [{ id: "l1", optionId: "lamp-230", cell: [0, 1] }],
    boxes: [],
    cables: [{ id: "k1", circuitId: "c1", cableOptionId: "cu-1.5", route: [[0, 5], [0, 1]] }],
  },
};
const unreviewed: powerDefence.Level = { ...base, id: "unreviewed", verify: ["check the breaker"] };
/** A short night (game-only numbers made up for the test). */
const nightly: powerDefence.Level = {
  ...base,
  id: "nightly",
  night: {
    duration_s: 3,
    overloadTripDelay_s: 1,
    storeHealth: 20,
    zombies: { walker: { health: 5, speed_cellsPerS: 1, damagePerS: 1 } },
    waves: [{ at_s: 0.5, kind: "walker", count: 2 }],
    lamp: { radius_cells: 2 },
    turrets: { "heat-tower": { range_cells: 3, damagePerS: 10 } },
  },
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
let recomputed: { userId: string; topicId: TopicId }[];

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
  };
};

async function setup(draftsVisible = false, tables: ListedTableState[] = []) {
  saved = [];
  recomputed = [];
  app = await buildTestApp(gameRoutes, {
    levels: () => [locked, unreviewed, base, nightly],
    draftsVisible: async () => draftsVisible,
    tableStates: async () => tables,
    runs: memoryRuns(),
    progress: {
      current: async (): Promise<MasteryLevel> => "none",
      recompute: async (userId: string, topicId: TopicId): Promise<MasteryLevel> => {
        recomputed.push({ userId, topicId });
        return "practising";
      },
    },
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
    expect(body.level).not.toHaveProperty("referenceDesign");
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

describe("POST /game/runs (the prediction, PD5)", () => {
  const design = base.referenceDesign;
  // l1: I = 230 W / 230 V = 1 A
  const post = async (body: unknown, headers?: Record<string, string>) =>
    app.inject({ method: "POST", url: "/game/runs", payload: body as object, ...(headers && { headers }) });

  it("requires a login", async () => {
    await setup();
    expect((await post({ levelId: "open", design, prediction: 1 })).statusCode).toBe(401);
    expect(saved).toEqual([]);
  });

  it("checks a student's prediction on the server and stores it as a practice attempt", async () => {
    await setup();
    const response = await post({ levelId: "open", design, prediction: 1.005 }, student);
    expect(response.statusCode).toBe(200);
    const body = response.json() as { runId: string; result: powerDefence.PredictionResult; mastery: MasteryLevel };
    expect(body.result).toMatchObject({ verdict: "correct", correct: true, expected: 1, unit: "ampere", topicId: "power-and-energy" });
    expect(body.mastery).toBe("practising");
    expect(saved).toHaveLength(1);
    expect(saved[0]).toMatchObject({
      userId: "anna",
      levelId: "open",
      design,
      attempt: {
        topicId: "power-and-energy",
        taskRef: "power-defence.open.prediction",
        difficulty: 1,
        outcome: "unaided",
        isCorrect: true,
      },
    });
    expect(recomputed).toEqual([{ userId: "anna", topicId: "power-and-energy" }]);
  });

  it("a wrong prediction gets the worked calculation and counts as a revealed solution", async () => {
    await setup();
    const body = (await post({ levelId: "open", design, prediction: 2 }, student)).json() as {
      result: powerDefence.PredictionResult;
    };
    expect(body.result).toMatchObject({ verdict: "incorrect", correct: false, expected: 1 });
    expect(body.result.worked).toEqual([expect.objectContaining({ kind: "load-current", loadId: "l1" })]);
    expect(saved[0]!.attempt).toMatchObject({ outcome: "solution_shown", isCorrect: false });
  });

  it("ignores any verdict the client sends", async () => {
    await setup();
    const response = await post({ levelId: "open", design, prediction: 5, verdict: "correct", correct: true }, student);
    expect((response.json() as { result: { correct: boolean } }).result.correct).toBe(false);
  });

  it("refuses a design that is not ready to power on, and stores nothing", async () => {
    await setup();
    const response = await post({ levelId: "open", design: { ...design, cables: [] }, prediction: 1 }, student);
    expect(response.statusCode).toBe(400);
    expect(response.json()).toEqual({ code: "GAME_DESIGN_NOT_READY" });
    expect(saved).toEqual([]);
  });

  it("refuses a malformed body", async () => {
    await setup();
    expect((await post({ levelId: "open", design, prediction: "egy" }, student)).statusCode).toBe(400);
    expect((await post({ levelId: "open", design: { circuits: "x" }, prediction: 1 }, student)).statusCode).toBe(400);
    expect(saved).toEqual([]);
  });

  it("hides unreviewed and locked levels from a student", async () => {
    await setup();
    expect((await post({ levelId: "unreviewed", design, prediction: 1 }, student)).statusCode).toBe(404);
    expect((await post({ levelId: "locked", design, prediction: 1 }, student)).statusCode).toBe(404);
    expect((await post({ levelId: "nope", design, prediction: 1 }, student)).statusCode).toBe(404);
  });

  it.each([["teacher", teacher], ["admin", admin]])("lets a %s play an unreviewed level for their own record", async (_role, headers) => {
    await setup();
    expect((await post({ levelId: "unreviewed", design, prediction: 1 }, headers)).statusCode).toBe(200);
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
      payload: { levelId: "open", design: base.referenceDesign, prediction: 2 },
      headers: student,
    });
    return (response.json() as { runId: string }).runId;
  }

  it("requires a login", async () => {
    const id = await played();
    expect((await get(id)).statusCode).toBe(401);
  });

  it("shows the player their run with the stored verdict", async () => {
    const id = await played();
    const response = await get(id, student);
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      run: {
        id,
        levelId: "open",
        userId: "anna",
        loads: [{ id: "l1", kind: "lamp" }],
        result: { verdict: "incorrect", expected: 1 },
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
      payload: { levelId, design: base.referenceDesign, prediction: 1 },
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
    expect(run.run).not.toHaveProperty("level.referenceDesign");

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

    const ctx = powerDefence.nightContext(nightly, base.referenceDesign);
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
