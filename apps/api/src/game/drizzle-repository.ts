import { and, eq, isNull, sql, TransactionRollbackError } from "drizzle-orm";
import { db } from "../db/index.js";
import { gameCampaigns, gameRuns } from "../db/schema/app.js";
import type {
  CampaignNightUpdate,
  CampaignRecord,
  GameRunRecord,
  GameRunRepository,
} from "./repository.js";

type RunRow = typeof gameRuns.$inferSelect;
type CampaignRow = typeof gameCampaigns.$inferSelect;

const toCampaign = (row: CampaignRow): CampaignRecord => ({
  id: row.id,
  userId: row.userId,
  levelId: row.levelId,
  status: row.status,
  day: row.day,
  retries: row.retries,
  createdAt: row.createdAt,
  finishedAt: row.finishedAt ?? null,
});

const toRecord = (row: RunRow): GameRunRecord => ({
  id: row.id,
  userId: row.userId,
  levelId: row.levelId,
  design: row.design,
  result: row.result,
  seed: row.seed ?? null,
  night: row.night ?? null,
  campaignId: row.campaignId ?? null,
  nightIndex: row.nightIndex ?? null,
  createdAt: row.createdAt,
});

/** Game runs in PostgreSQL (`game_runs`). */
export const drizzleGameRunRepository: GameRunRepository = {
  async saveRun({
    userId,
    levelId,
    topicId,
    design,
    result,
    seed,
    campaignId,
    nightIndex,
  }) {
    const [row] = await db()
      .insert(gameRuns)
      .values({
        userId,
        levelId,
        topicId,
        design,
        result,
        seed: seed ?? null,
        campaignId: campaignId ?? null,
        nightIndex: nightIndex ?? null,
        // A run with a night is finished at dawn.
        finishedAt: seed == null ? new Date() : null,
      })
      .returning();
    return toRecord(row!);
  },

  async findRun(id) {
    const [row] = await db()
      .select()
      .from(gameRuns)
      .where(eq(gameRuns.id, id))
      .limit(1);
    return row ? toRecord(row) : null;
  },

  async saveNight(id, night) {
    const updated = await db()
      .update(gameRuns)
      .set({
        night,
        nightsSurvived: night.outcome.survived ? 1 : 0,
        penalties: night.outcome.cratesTotal - night.outcome.cratesSaved,
        finishedAt: new Date(),
      })
      .where(and(eq(gameRuns.id, id), isNull(gameRuns.night)))
      .returning({ id: gameRuns.id });
    return updated.length > 0;
  },

  async createCampaign({ userId, levelId, topicId, day }) {
    return db().transaction(async (tx) => {
      await tx
        .update(gameCampaigns)
        .set({
          status: "abandoned",
          updatedAt: new Date(),
          finishedAt: new Date(),
        })
        .where(
          and(
            eq(gameCampaigns.userId, userId),
            eq(gameCampaigns.levelId, levelId),
            eq(gameCampaigns.status, "active"),
          ),
        );
      const [row] = await tx
        .insert(gameCampaigns)
        .values({ userId, levelId, topicId, day })
        .returning();
      return toCampaign(row!);
    });
  },

  async findCampaign(id) {
    const [row] = await db()
      .select()
      .from(gameCampaigns)
      .where(eq(gameCampaigns.id, id))
      .limit(1);
    return row ? toCampaign(row) : null;
  },

  async findActiveCampaign(userId, levelId) {
    const [row] = await db()
      .select()
      .from(gameCampaigns)
      .where(
        and(
          eq(gameCampaigns.userId, userId),
          eq(gameCampaigns.levelId, levelId),
          eq(gameCampaigns.status, "active"),
        ),
      )
      .limit(1);
    return row ? toCampaign(row) : null;
  },

  async saveCampaignNight({
    runId,
    night,
    campaignId,
    fromNight,
    status,
    day,
    lost,
  }) {
    try {
      return await saveCampaignNightTx({
        runId,
        night,
        campaignId,
        fromNight,
        status,
        day,
        lost,
      });
    } catch (error) {
      // Both writes or neither: the run already had its night.
      if (error instanceof TransactionRollbackError) return false;
      throw error;
    }
  },
};

async function saveCampaignNightTx({
  runId,
  night,
  campaignId,
  fromNight,
  status,
  day,
  lost,
}: CampaignNightUpdate) {
  return db().transaction(async (tx) => {
    // The campaign moves on only from the night this run played.
    const moved = await tx
      .update(gameCampaigns)
      .set({
        status,
        day,
        retries: lost
          ? sql`${gameCampaigns.retries} + 1`
          : gameCampaigns.retries,
        updatedAt: new Date(),
        finishedAt: status === "won" ? new Date() : null,
      })
      .where(
        and(
          eq(gameCampaigns.id, campaignId),
          eq(gameCampaigns.status, "active"),
          sql`(${gameCampaigns.day} ->> 'night')::int = ${fromNight}`,
        ),
      )
      .returning({ id: gameCampaigns.id });
    if (moved.length === 0) return false;
    const updated = await tx
      .update(gameRuns)
      .set({
        night,
        nightsSurvived: night.outcome.survived ? 1 : 0,
        penalties: night.outcome.cratesTotal - night.outcome.cratesSaved,
        finishedAt: new Date(),
      })
      .where(and(eq(gameRuns.id, runId), isNull(gameRuns.night)))
      .returning({ id: gameRuns.id });
    if (updated.length === 0) {
      tx.rollback();
      return false;
    }
    return true;
  });
}
