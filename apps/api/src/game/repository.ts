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
  /** The campaign the run belongs to and the night it plays (PD10c). */
  campaignId?: string | null;
  nightIndex?: number | null;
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
  campaignId: string | null;
  /** 0-based night of the campaign this run plays; null outside a campaign. */
  nightIndex: number | null;
  createdAt: Date;
}

/**
 * A campaign (docs/POWER_DEFENCE.md §7.4c, PD10c): several nights of one level
 * on the same yard. `day` is the morning the player builds from; the server
 * owns it (wallet, owned design, damaged cables, crates left).
 */
export type CampaignStatus = "active" | "won" | "abandoned";

export interface CampaignRecord {
  id: string;
  userId: string;
  levelId: string;
  status: CampaignStatus;
  day: powerDefence.CampaignDay;
  /** Nights lost and played again from their morning. */
  retries: number;
  createdAt: Date;
  finishedAt: Date | null;
}

export interface NewCampaign {
  userId: string;
  levelId: string;
  topicId: TopicId;
  day: powerDefence.CampaignDay;
}

/** A campaign night's result: the run's night and the campaign's next state, stored together. */
export interface CampaignNightUpdate {
  runId: string;
  night: StoredNight;
  campaignId: string;
  /** The campaign must still be active and at this night, or nothing is stored. */
  fromNight: number;
  status: "active" | "won";
  /** The next morning (after a lost night: the same morning again). */
  day: powerDefence.CampaignDay;
  /** The night was lost: one more retry. */
  lost: boolean;
}

/** The player's taps and the outcome the server got by replaying them (PD4). */
export interface StoredNight {
  actions: powerDefence.LoggedAction[];
  outcome: powerDefence.NightOutcome;
  /** A campaign night (PD10c/d): what it did to the campaign, as worked out then. */
  campaign?: StoredCampaignNight;
}

export interface StoredCampaignNight {
  /** After this night: lost means the same morning is played again. */
  status: "active" | "won" | "lost";
  /** 0-based night played, and the campaign's length. */
  night: number;
  nightCount: number;
  income: powerDefence.NightIncome;
  cost: powerDefence.DayCost;
  /** The wallet the next morning (after a lost night: unchanged; once won: the final one). */
  wallet: number;
}

export interface GameRunRepository {
  saveRun(input: NewGameRun): Promise<GameRunRecord>;
  findRun(id: string): Promise<GameRunRecord | null>;
  /** Stores the night once; false when the run already has one (or does not exist). */
  saveNight(id: string, night: StoredNight): Promise<boolean>;

  /** Starts a campaign; the user's active campaign on the same level is abandoned. */
  createCampaign(input: NewCampaign): Promise<CampaignRecord>;
  findCampaign(id: string): Promise<CampaignRecord | null>;
  findActiveCampaign(userId: string, levelId: string): Promise<CampaignRecord | null>;
  /**
   * Stores a campaign run's night and moves the campaign on, atomically. False
   * when the run already has a night or the campaign is no longer active at
   * `fromNight` (another run of that night was played first).
   */
  saveCampaignNight(update: CampaignNightUpdate): Promise<boolean>;
}
