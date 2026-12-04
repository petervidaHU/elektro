import { eq } from "drizzle-orm";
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
  createdAt: row.createdAt,
});

/** Game runs in PostgreSQL (`game_runs`, plus the prediction in `practice_attempts`). */
export const drizzleGameRunRepository: GameRunRepository = {
  async saveRun({ userId, levelId, design, result, attempt }) {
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
        .values({ userId, levelId, topicId: attempt.topicId, design, result, practiceAttemptId: stored!.id, finishedAt: now })
        .returning();
      return toRecord(row!);
    });
  },

  async findRun(id) {
    const [row] = await db().select().from(gameRuns).where(eq(gameRuns.id, id)).limit(1);
    return row ? toRecord(row) : null;
  },
};
