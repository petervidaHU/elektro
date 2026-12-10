import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";
import { ERROR_CODES, hasAtLeastRole, powerDefence, randomSeed, type ListedTableState } from "@elektro/shared";
import { HttpError, notFound, parseBody } from "../lib/http-error.js";
import type { CampaignRecord, GameRunRepository } from "../game/repository.js";

export interface GameRouteOptions extends Record<string, unknown> {
  /** The valid level files (`content/games/power-defence/levels`). */
  levels: () => readonly powerDefence.Level[];
  /** The admin setting: may students see unapproved drafts (Q32)? */
  draftsVisible: () => Promise<boolean>;
  /** Reference tables and their verification state, for the tier-3+ lock. */
  tableStates: () => Promise<ListedTableState[]>;
  runs: GameRunRepository;
}

const levelParams = z.object({ levelId: z.string().min(1).max(60) });
const runParams = z.object({ runId: z.string() });
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The client sends its design, never what happens when it is switched on. */
const runBody = z.object({
  levelId: z.string().min(1).max(60),
  design: powerDefence.designSchema,
  /** The campaign this power-on belongs to (PD10c); without it the level's first night is played alone. */
  campaignId: z.string().max(60).optional(),
});

const campaignBody = z.object({ levelId: z.string().min(1).max(60) });
const campaignParams = z.object({ campaignId: z.string() });

/** What the client sees of a campaign: the server owns the wallet (§7.4c). */
function campaignView(level: powerDefence.Level | undefined, campaign: CampaignRecord) {
  return {
    id: campaign.id,
    levelId: campaign.levelId,
    status: campaign.status,
    night: campaign.day.night,
    nightCount: level?.nights.length ?? 0,
    wallet: campaign.day.wallet,
    damagedCableIds: campaign.day.damagedCableIds,
    retries: campaign.retries,
  };
}

/** At dawn the client sends its taps, never an outcome (PD4). */
const nightBody = z.object({ actions: powerDefence.nightLogSchema });

/**
 * Power-defence levels (docs/POWER_DEFENCE.md §7.2-7.3). Login required, like
 * practice. A student sees reviewed levels (and unreviewed ones only when the
 * admin allows drafts, Q32); a level whose reference tables are not verified
 * is listed as locked and cannot be opened. Teachers and admins see
 * everything, including what a locked level waits for. Players never get the
 * reference design (the answer key) or the review notes.
 */
export const gameRoutes: FastifyPluginAsync<GameRouteOptions> = async (app, options) => {
  async function visibleLevels(staff: boolean) {
    const draftsVisible = staff || (await options.draftsVisible());
    const tables = await options.tableStates();
    return [...options.levels()]
      .filter((level) => draftsVisible || !powerDefence.isUnreviewedLevel(level))
      .sort((a, b) => a.tier - b.tier || a.id.localeCompare(b.id))
      .map((level) => ({ level, ...powerDefence.levelLockState(level, tables) }));
  }

  app.get("/game/power-defence/levels", async (request, reply) => {
    const user = app.requireUser(request);
    const staff = hasAtLeastRole(user.role, "teacher");
    reply.header("cache-control", "no-store");
    return {
      levels: (await visibleLevels(staff)).map(({ level, locked, unmet }) => ({
        id: level.id,
        tier: level.tier,
        topics: level.topics,
        locked,
        unreviewed: powerDefence.isUnreviewedLevel(level),
        unmet: staff ? unmet : [],
      })),
    };
  });

  /** A level the user may play: hidden and (for students) locked levels do not exist. */
  async function playable(levelId: string, staff: boolean) {
    const found = (await visibleLevels(staff)).find(({ level }) => level.id === levelId);
    if (!found || (found.locked && !staff)) throw notFound();
    return found;
  }

  app.get("/game/power-defence/levels/:levelId", async (request, reply) => {
    const user = app.requireUser(request);
    const staff = hasAtLeastRole(user.role, "teacher");
    const { levelId } = parseBody(levelParams, request.params);
    reply.header("cache-control", "no-store");

    const found = await playable(levelId, staff);
    const active = await options.runs.findActiveCampaign(user.id, found.level.id);
    return {
      level: powerDefence.playableLevel(found.level),
      locked: found.locked,
      unreviewed: powerDefence.isUnreviewedLevel(found.level),
      /** The player's campaign on this level to continue, if any (PD10c). */
      activeCampaignId: active?.id ?? null,
    };
  });

  /**
   * Starts a campaign (§7.4c, PD10c): night 1 with the start budget. The
   * player's active campaign on the same level is abandoned (restart).
   */
  app.post("/game/campaigns", async (request) => {
    const user = app.requireUser(request);
    const staff = hasAtLeastRole(user.role, "teacher");
    const { levelId } = parseBody(campaignBody, request.body);
    const { level } = await playable(levelId, staff);
    if (level.nights.length === 0) throw new HttpError(409, ERROR_CODES.GAME_NO_NIGHT);
    const campaign = await options.runs.createCampaign({
      userId: user.id,
      levelId: level.id,
      topicId: level.topics[0]!,
      day: powerDefence.startCampaign(level, level.economy),
    });
    return { campaign: campaignView(level, campaign) };
  });

  /** A campaign with its morning: the player's own, or any student's for teachers. */
  app.get("/game/campaigns/:campaignId", async (request, reply) => {
    const user = app.requireUser(request);
    const { campaignId } = parseBody(campaignParams, request.params);
    reply.header("cache-control", "no-store");
    const campaign = UUID.test(campaignId) ? await options.runs.findCampaign(campaignId) : null;
    if (!campaign || (campaign.userId !== user.id && !hasAtLeastRole(user.role, "teacher"))) throw notFound();
    const level = options.levels().find((item) => item.id === campaign.levelId);
    return {
      campaign: campaignView(level, campaign),
      /** The design switched on last night and the crates left: the day's starting point. */
      day: { owned: campaign.day.owned, crates: campaign.day.crates },
      level: level ? powerDefence.playableLevel(level) : null,
    };
  });

  /**
   * Power-on: the server rebuilds the circuit from the posted design, works
   * out what happens when it is switched on and stores the run. Game runs do
   * not count towards topic progress (Q41).
   */
  app.post("/game/runs", async (request) => {
    const user = app.requireUser(request);
    const staff = hasAtLeastRole(user.role, "teacher");
    const body = parseBody(runBody, request.body);
    const { level } = await playable(body.levelId, staff);

    if (body.campaignId !== undefined) {
      // A campaign day (PD10c): paid from the server's wallet, not the start budget.
      const campaign = UUID.test(body.campaignId) ? await options.runs.findCampaign(body.campaignId) : null;
      if (!campaign || campaign.userId !== user.id || campaign.levelId !== level.id) throw notFound();
      if (campaign.status !== "active") throw new HttpError(409, ERROR_CODES.GAME_CAMPAIGN_DONE);
      const readiness = powerDefence.designReadiness(level, body.design);
      const blocking = readiness.issues.filter((issue) => issue.code !== "over-budget");
      if (blocking.length > 0 || readiness.unconnectedLoadIds.length > 0 || readiness.noLoads) {
        throw new HttpError(400, ERROR_CODES.GAME_DESIGN_NOT_READY);
      }
      if (powerDefence.damagedCableIssues(campaign.day, body.design).length > 0) {
        throw new HttpError(400, ERROR_CODES.GAME_CABLE_DAMAGED);
      }
      if (powerDefence.dayCost(level, level.economy, campaign.day, body.design).net > campaign.day.wallet) {
        throw new HttpError(400, ERROR_CODES.GAME_OVER_BUDGET);
      }
      const run = await options.runs.saveRun({
        userId: user.id,
        levelId: level.id,
        topicId: level.topics[0]!,
        design: body.design,
        result: { powerOn: powerDefence.powerOnSummary(level, body.design) },
        seed: randomSeed(),
        campaignId: campaign.id,
        nightIndex: campaign.day.night,
      });
      return { runId: run.id, night: true };
    }

    if (!powerDefence.designReadiness(level, body.design).ready) {
      throw new HttpError(400, ERROR_CODES.GAME_DESIGN_NOT_READY);
    }
    const run = await options.runs.saveRun({
      userId: user.id,
      levelId: level.id,
      topicId: level.topics[0]!,
      design: body.design,
      result: { powerOn: powerDefence.powerOnSummary(level, body.design) },
      // The night is seeded here, so the client cannot pick a lucky one.
      seed: level.nights.length > 0 ? randomSeed() : null,
    });
    return { runId: run.id, night: level.nights.length > 0 };
  });

  /**
   * Dawn (PD4): the player posts the night's tap log; the server replays the
   * night from the run's seed and design with the shared simulation and
   * stores that outcome. Only the player's own run, and only once.
   */
  app.post("/game/runs/:runId/night", async (request) => {
    const user = app.requireUser(request);
    const { runId } = parseBody(runParams, request.params);
    const run = UUID.test(runId) ? await options.runs.findRun(runId) : null;
    if (!run || run.userId !== user.id) throw notFound();
    const body = parseBody(nightBody, request.body);

    const level = options.levels().find((item) => item.id === run.levelId);
    if (!level || level.nights.length === 0 || run.seed === null) throw new HttpError(409, ERROR_CODES.GAME_NO_NIGHT);
    if (run.night) throw new HttpError(409, ERROR_CODES.GAME_NIGHT_DONE);

    if (run.campaignId !== null && run.nightIndex !== null) {
      // A campaign night (PD10c): replayed with the crates left, then the campaign moves on.
      const campaign = await options.runs.findCampaign(run.campaignId);
      if (!campaign || campaign.status === "abandoned") throw new HttpError(409, ERROR_CODES.GAME_CAMPAIGN_DONE);
      if (campaign.status !== "active" || campaign.day.night !== run.nightIndex) {
        throw new HttpError(409, ERROR_CODES.GAME_CAMPAIGN_STALE);
      }
      const ctx = powerDefence.nightContext(level, run.design, { night: run.nightIndex, crates: campaign.day.crates });
      const state = powerDefence.runNight(ctx, run.seed, body.actions);
      const outcome = powerDefence.nightOutcome(ctx, state);
      const result = powerDefence.afterNight(level, level.economy, level.nights.length, campaign.day, run.design, state);
      const next: CampaignRecord = {
        ...campaign,
        status: result.status === "won" ? "won" : "active",
        // Won: the yard as it stands at the last dawn.
        day: result.next ?? result.dawn,
        retries: campaign.retries + (result.status === "lost" ? 1 : 0),
      };
      const stored = await options.runs.saveCampaignNight({
        runId: run.id,
        night: {
          actions: body.actions,
          outcome,
          campaign: {
            status: result.status,
            night: run.nightIndex,
            nightCount: level.nights.length,
            income: result.income,
            cost: result.cost,
            wallet: next.day.wallet,
          },
        },
        campaignId: campaign.id,
        fromNight: run.nightIndex,
        status: next.status === "won" ? "won" : "active",
        day: next.day,
        lost: result.status === "lost",
      });
      if (!stored) throw new HttpError(409, ERROR_CODES.GAME_CAMPAIGN_STALE);
      return { outcome, campaign: campaignView(level, next), income: result.income, cost: result.cost };
    }

    const ctx = powerDefence.nightContext(level, run.design);
    const outcome = powerDefence.nightOutcome(ctx, powerDefence.runNight(ctx, run.seed, body.actions));
    if (!(await options.runs.saveNight(run.id, { actions: body.actions, outcome }))) {
      throw new HttpError(409, ERROR_CODES.GAME_NIGHT_DONE);
    }
    return { outcome };
  });

  /** A run's results screen: the player's own, or any student's for teachers. */
  app.get("/game/runs/:runId", async (request, reply) => {
    const user = app.requireUser(request);
    const { runId } = parseBody(runParams, request.params);
    reply.header("cache-control", "no-store");
    const run = UUID.test(runId) ? await options.runs.findRun(runId) : null;
    if (!run || (run.userId !== user.id && !hasAtLeastRole(user.role, "teacher"))) throw notFound();
    const level = options.levels().find((item) => item.id === run.levelId);
    return {
      run: {
        id: run.id,
        userId: run.userId,
        levelId: run.levelId,
        tier: level?.tier ?? null,
        /** To name the loads on the results screen ("2. lámpa"); empty if the level file is gone or the design is from an older format. */
        loads: runLoads(level, run.design),
        createdAt: run.createdAt.toISOString(),
        design: run.design,
        result: run.result,
        seed: run.seed,
        campaignId: run.campaignId,
        nightIndex: run.nightIndex,
        hasNight: (level?.nights.length ?? 0) > 0,
        night: run.night,
        /** The level without its answer key: the night screen runs the same simulation in the browser. */
        level: level ? powerDefence.playableLevel(level) : null,
      },
    };
  });
};

/** The run's placed loads with their kind, in placement order. */
function runLoads(level: powerDefence.Level | undefined, design: unknown): { id: string; kind: powerDefence.LoadKind }[] {
  const parsed = powerDefence.designSchema.safeParse(design);
  if (!level || !parsed.success) return [];
  return parsed.data.loads.flatMap((load) => {
    const kind = level.loadOptions.find((option) => option.id === load.optionId)?.kind;
    return kind ? [{ id: load.id, kind }] : [];
  });
}
