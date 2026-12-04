import { afterEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import type { ListedTableState, powerDefence } from "@elektro/shared";
import { as, buildTestApp } from "../test/test-app.js";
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
  topics: ["ohms-law"],
  requiresTables: [],
  grid: { width: 6, height: 6, cellLength_m: 5 },
  board: [0, 5],
  supply: {
    nominalVoltage_V: 230,
    loopImpedance_ohm: 0.4,
    mainBreaker: { id: "main", rating_A: 25, overloadTripCurrent_A: 30, instantTripCurrent_A: 250 },
  },
  breakerOptions: [{ id: "b1", rating_A: 10, overloadTripCurrent_A: 13, instantTripCurrent_A: 50, cost: 5 }],
  cableOptions: [{ id: "cu-1.5", material: "copper", crossSection_mm2: 1.5, costPerCell: 1 }],
  loads: [{ id: "lamp1", kind: "lamp", power_W: 230, cell: [0, 1] }],
  budget: 50,
  prediction: { quantity: "load-current", loadId: "lamp1" },
  referenceDesign: {
    circuits: [{ id: "c1", breakerOptionId: "b1" }],
    cables: [{ id: "k1", feed: { circuitId: "c1" }, cableOptionId: "cu-1.5", route: [[0, 5], [0, 1]] }],
  },
};
const unreviewed: powerDefence.Level = { ...base, id: "unreviewed", verify: ["check the breaker"] };
const locked: powerDefence.Level = {
  ...base,
  id: "locked",
  tier: 3,
  requiresTables: ["current-carrying-capacity", "mcb-trip-characteristics"],
};

let app: FastifyInstance;
afterEach(async () => app.close());

async function setup(draftsVisible = false, tables: ListedTableState[] = []) {
  app = await buildTestApp(gameRoutes, {
    levels: () => [locked, unreviewed, base],
    draftsVisible: async () => draftsVisible,
    tableStates: async () => tables,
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
      { id: "open", tier: 1, topics: ["ohms-law"], locked: false, unreviewed: false, unmet: [] },
      { id: "locked", tier: 3, topics: ["ohms-law"], locked: true, unreviewed: false, unmet: [] },
    ]);
  });

  it("shows a student unreviewed levels when the admin allows drafts", async () => {
    await setup(true);
    const body = (await list(student)).json() as { levels: { id: string }[] };
    expect(body.levels.map((level) => level.id)).toEqual(["open", "unreviewed", "locked"]);
  });

  it.each([["teacher", teacher], ["admin", admin]])("shows a %s every level and what a locked one waits for", async (_role, headers) => {
    await setup(false, [{ key: "current-carrying-capacity", latest: { status: "verified" }, liveVersion: 1 }]);
    const body = (await list(headers)).json() as { levels: { id: string; unmet: string[] }[] };
    expect(body.levels.map((level) => level.id)).toEqual(["open", "unreviewed", "locked"]);
    expect(body.levels[2]!.unmet).toEqual(["mcb-trip-characteristics"]);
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
