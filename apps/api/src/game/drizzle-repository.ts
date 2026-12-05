import { and, eq, isNull } from "drizzle-orm";
import { db } from "../db/index.js";
import { gameRuns, practiceAttempts } from "../db/schema/app.js";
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

/** Game runs in PostgreSQL (`game_runs`, plus the prediction in `practice_attempts`). */
export const drizzleGameRunRepository: GameRunRepository = {
  async saveRun({ userId, levelId, design, result, attempt, seed }) {
    return db().transaction(async (tx) => {
      const now = new Date();
      const [stored] = await tx
        .insert(practiceAttempts)
        .values({
          userId,
          topicId: attempt.topicId,
          taskRef: attempt.taskRef,
          isCorrect: attempt.isCorrect,
          difficulty: attempt.difficulty,
          outcome: attempt.outcome,
          completedAt: now,
        })
        .returning({ id: practiceAttempts.id });
      const [row] = await tx
        .insert(gameRuns)
        .values({
          userId,
          levelId,
          topicId: attempt.topicId,
          design,
          result,
          practiceAttemptId: stored!.id,
          seed: seed ?? null,
          // A run with a night is finished at dawn.
          finishedAt: seed == null ? now : null,
        })
        .returning();
      return toRecord(row!);
    });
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
