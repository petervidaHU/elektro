import type { powerDefence } from "@elektro/shared";

/**
 * What the API returns about a power-defence campaign (docs/POWER_DEFENCE.md
 * §7.4c, PD10c). The server owns the wallet; the browser only shows it.
 */
export interface CampaignView {
  id: string;
  levelId: string;
  status: "active" | "won" | "abandoned";
  /** 0-based night the current day leads to. */
  night: number;
  nightCount: number;
  wallet: number;
  damagedCableIds: string[];
  retries: number;
}

/** `GET /api/game/campaigns/:id`. */
export interface CampaignResponse {
  campaign: CampaignView;
  /** The design switched on last night and the crates left. */
  day: { owned: powerDefence.Design; crates: powerDefence.Cell[] };
  level: powerDefence.PlayableLevel | null;
}

/** A campaign night as stored with its run: what it did to the campaign. */
export interface CampaignNightView {
  status: "active" | "won" | "lost";
  night: number;
  nightCount: number;
  income: powerDefence.NightIncome;
  cost: powerDefence.DayCost;
  wallet: number;
}

/** The build URL of a campaign's next day. */
export const campaignBuildPath = (levelId: string, campaignId: string) =>
  `game/power-defence/${levelId}/build?campaign=${encodeURIComponent(campaignId)}`;

/** Where a day's design is kept in the tab: per campaign and night, so a new day starts from what is owned. */
export const campaignDesignKey = (campaign: Pick<CampaignView, "id" | "night">) => `campaign:${campaign.id}:${campaign.night}`;
