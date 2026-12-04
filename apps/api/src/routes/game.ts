import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";
import { ERROR_CODES, hasAtLeastRole, powerDefence, type ListedTableState } from "@elektro/shared";
import { HttpError, notFound, parseBody } from "../lib/http-error.js";
import type { GameRunRepository } from "../game/repository.js";
import type { ProgressService } from "../practice/repository.js";

export interface GameRouteOptions extends Record<string, unknown> {
  /** The valid level files (`content/games/power-defence/levels`). */
  levels: () => readonly powerDefence.Level[];
  /** The admin setting: may students see unapproved drafts (Q32)? */
  draftsVisible: () => Promise<boolean>;
  /** Reference tables and their verification state, for the tier-3+ lock. */
  tableStates: () => Promise<ListedTableState[]>;
  runs: GameRunRepository;
  progress: ProgressService;
}

const levelParams = z.object({ levelId: z.string().min(1).max(60) });
const runParams = z.object({ runId: z.string() });
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The client sends its design and a number, never a verdict. */
const runBody = z.object({
  levelId: z.string().min(1).max(60),
  design: powerDefence.designSchema,
  prediction: z.number().finite().min(0).max(1_000_000),
});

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
    return {
      level: powerDefence.playableLevel(found.level),
      locked: found.locked,
      unreviewed: powerDefence.isUnreviewedLevel(found.level),
    };
  });

  /**
   * Power-on (PD5): the server rebuilds the circuit from the posted design,
   * checks the prediction with the practice tolerance and stores the run plus
   * a practice attempt (correct = unaided, wrong = solution shown, §7.3).
   */
  app.post("/game/runs", async (request) => {
    const user = app.requireUser(request);
    const staff = hasAtLeastRole(user.role, "teacher");
    const body = parseBody(runBody, request.body);
    const { level } = await playable(body.levelId, staff);

    if (!powerDefence.designReadiness(level, body.design).ready) {
      throw new HttpError(400, ERROR_CODES.GAME_DESIGN_NOT_READY);
    }
    const result = powerDefence.checkPrediction(level, body.design, body.prediction);
    const run = await options.runs.saveRun({
      userId: user.id,
      levelId: level.id,
      design: body.design,
      result,
      attempt: {
        topicId: result.topicId,
        taskRef: powerDefence.predictionTaskRef(level.id),
        difficulty: powerDefence.predictionDifficulty(level.tier),
        outcome: powerDefence.predictionOutcome(result.correct),
        isCorrect: result.correct,
      },
    });
    const mastery = await options.progress.recompute(user.id, result.topicId);
    return { runId: run.id, result, mastery };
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
