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
  /** The night's seed (PD4), when the level has a night. */
  seed?: number | null;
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
  seed: number | null;
  /** The night as the server replayed it; null until it is played. */
  night: StoredNight | null;
  createdAt: Date;
}

/** The player's taps and the outcome the server got by replaying them (PD4). */
export interface StoredNight {
  actions: powerDefence.LoggedAction[];
  outcome: powerDefence.NightOutcome;
}

export interface GameRunRepository {
  /** Stores the run and its practice attempt together. */
  saveRun(input: NewGameRun): Promise<GameRunRecord>;
  findRun(id: string): Promise<GameRunRecord | null>;
  /** Stores the night once; false when the run already has one (or does not exist). */
  saveNight(id: string, night: StoredNight): Promise<boolean>;
}
