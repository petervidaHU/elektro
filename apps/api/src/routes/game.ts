import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";
import { hasAtLeastRole, powerDefence, type ListedTableState } from "@elektro/shared";
import { notFound, parseBody } from "../lib/http-error.js";

export interface GameRouteOptions {
  /** The valid level files (`content/games/power-defence/levels`). */
  levels: () => readonly powerDefence.Level[];
  /** The admin setting: may students see unapproved drafts (Q32)? */
  draftsVisible: () => Promise<boolean>;
  /** Reference tables and their verification state, for the tier-3+ lock. */
  tableStates: () => Promise<ListedTableState[]>;
}

const levelParams = z.object({ levelId: z.string().min(1).max(60) });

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

  app.get("/game/power-defence/levels/:levelId", async (request, reply) => {
    const user = app.requireUser(request);
    const staff = hasAtLeastRole(user.role, "teacher");
    const { levelId } = parseBody(levelParams, request.params);
    reply.header("cache-control", "no-store");

    const found = (await visibleLevels(staff)).find(({ level }) => level.id === levelId);
    if (!found || (found.locked && !staff)) throw notFound();
    return {
      level: powerDefence.playableLevel(found.level),
      locked: found.locked,
      unreviewed: powerDefence.isUnreviewedLevel(found.level),
    };
  });
};
