import type { Difficulty, powerDefence, TaskOutcome, TopicId } from "@elektro/shared";

/**
 * Storage for game runs (docs/POWER_DEFENCE.md §7.3). The routes only talk to
 * this interface, so the flow and its authorization rules are tested with an
 * in-memory store; production uses the Drizzle implementation.
 */
export interface NewGameRun {
  userId: string;
  levelId: string;
  design: powerDefence.Design;
  /** The server's verdict, stored as shown: later level edits never rewrite history. */
  result: powerDefence.PredictionResult;
  /** The prediction as a practice attempt (no session), so it feeds topic progress. */
  attempt: {
    topicId: TopicId;
    taskRef: string;
    difficulty: Difficulty;
    outcome: Exclude<TaskOutcome, "in_progress">;
    isCorrect: boolean;
  };
}

export interface GameRunRecord {
  id: string;
  userId: string;
  levelId: string;
  design: powerDefence.Design;
  result: powerDefence.PredictionResult;
  createdAt: Date;
}

export interface GameRunRepository {
  /** Stores the run and its practice attempt together. */
  saveRun(input: NewGameRun): Promise<GameRunRecord>;
  findRun(id: string): Promise<GameRunRecord | null>;
}
