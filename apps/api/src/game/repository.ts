import type { powerDefence, TopicId } from "@elektro/shared";

/**
 * Storage for game runs (docs/POWER_DEFENCE.md §7.3). The routes only talk to
 * this interface, so the flow and its authorization rules are tested with an
 * in-memory store; production uses the Drizzle implementation.
 */
export interface NewGameRun {
  userId: string;
  levelId: string;
  /** The level's main topic, for the History filter. */
  topicId: TopicId;
  design: powerDefence.Design;
  /** The server's power-on summary, stored as shown: later level edits never rewrite history. */
  result: GameRunResult;
  /** The night's seed (PD4), when the level has a night. */
  seed?: number | null;
}

export interface GameRunResult {
  powerOn: powerDefence.PowerOnSummary;
}

export interface GameRunRecord {
  id: string;
  userId: string;
  levelId: string;
  design: powerDefence.Design;
  result: GameRunResult;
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
  saveRun(input: NewGameRun): Promise<GameRunRecord>;
  findRun(id: string): Promise<GameRunRecord | null>;
  /** Stores the night once; false when the run already has one (or does not exist). */
  saveNight(id: string, night: StoredNight): Promise<boolean>;
}
