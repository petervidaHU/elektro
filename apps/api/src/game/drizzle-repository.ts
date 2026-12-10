import { and, eq, isNull } from "drizzle-orm";
import { db } from "../db/index.js";
import { gameRuns } from "../db/schema/app.js";
import type { GameRunRecord, GameRunRepository } from "./repository.js";

type RunRow = typeof gameRuns.$inferSelect;

const toRecord = (row: RunRow): GameRunRecord => ({
  id: row.id,
  userId: row.userId,
  levelId: row.levelId,
  design: row.design,
  result: row.result,
  seed: row.seed ?? null,
  night: row.night ?? null,
  createdAt: row.createdAt,
});

/** Game runs in PostgreSQL (`game_runs`). */
export const drizzleGameRunRepository: GameRunRepository = {
  async saveRun({ userId, levelId, topicId, design, result, seed }) {
    const [row] = await db()
      .insert(gameRuns)
      .values({
        userId,
        levelId,
        topicId,
        design,
        result,
        seed: seed ?? null,
        // A run with a night is finished at dawn.
        finishedAt: seed == null ? new Date() : null,
      })
      .returning();
    return toRecord(row!);
  },

  async findRun(id) {
    const [row] = await db().select().from(gameRuns).where(eq(gameRuns.id, id)).limit(1);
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
};
