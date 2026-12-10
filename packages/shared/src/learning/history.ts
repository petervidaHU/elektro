import type { SessionStatus } from "../practice/view.js";
import type { TopicId } from "../syllabus/topics.js";

/** One entry of the history feed (plan §3.4 J6); simulator entries join later. */
export type HistoryEntry =
  | { kind: "lesson"; at: string; topicId: TopicId; slug: string; title: string; completed: boolean }
  | {
      kind: "practice";
      at: string;
      topicId: TopicId;
      sessionId: string;
      taskCount: number;
      unaided: number;
      status: SessionStatus;
    }
  | {
      /** A power-defence run (docs/POWER_DEFENCE.md §7.3): its level and how the night went. */
      kind: "game";
      at: string;
      topicId: TopicId;
      runId: string;
      levelId: string;
      /** The night (PD4): survived or not; null when the level has none or it is not played yet. */
      survived?: boolean | null;
      /** A campaign (§7.4c) is one entry: its latest run, and how far it got. */
      campaign?: { nightsSurvived: number; won: boolean; retries: number };
    };

type GameEntry = Extract<HistoryEntry, { kind: "game" }>;

export interface GameRunRow {
  id: string;
  levelId: string;
  topicId: TopicId;
  /** ISO timestamp. */
  createdAt: string;
  survived: boolean | null;
  campaignId: string | null;
}

export interface GameCampaignRow {
  id: string;
  status: "active" | "won" | "abandoned";
  /** 0-based night the campaign's current day leads to (the last one once won). */
  night: number;
  retries: number;
}

/**
 * Game runs as History entries (docs/POWER_DEFENCE.md §7.4c): a run outside a
 * campaign is its own entry; a campaign's runs fold into one entry, its latest
 * run (newest first in `runs`), with the nights survived.
 */
export function gameHistoryEntries(runs: readonly GameRunRow[], campaigns: readonly GameCampaignRow[]): GameEntry[] {
  const byId = new Map(campaigns.map((campaign) => [campaign.id, campaign]));
  const seen = new Set<string>();
  const entries: GameEntry[] = [];
  for (const run of runs) {
    const base: GameEntry = { kind: "game", at: run.createdAt, topicId: run.topicId, runId: run.id, levelId: run.levelId, survived: run.survived };
    if (run.campaignId === null) {
      entries.push(base);
      continue;
    }
    const campaign = byId.get(run.campaignId);
    if (!campaign || seen.has(campaign.id)) continue;
    seen.add(campaign.id);
    const won = campaign.status === "won";
    entries.push({ ...base, campaign: { nightsSurvived: campaign.night + (won ? 1 : 0), won, retries: campaign.retries } });
  }
  return entries;
}

export type HistoryKind = HistoryEntry["kind"];

/** Calendar day of a timestamp in a time zone, `YYYY-MM-DD`. */
export function dayKey(iso: string, timeZone: string): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date(iso));
}

export interface HistoryDay {
  day: string;
  entries: HistoryEntry[];
}

/** Reverse-chronological feed grouped by day. */
export function groupByDay(entries: readonly HistoryEntry[], timeZone: string): HistoryDay[] {
  const sorted = [...entries].sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
  const days: HistoryDay[] = [];
  for (const entry of sorted) {
    const day = dayKey(entry.at, timeZone);
    const last = days[days.length - 1];
    if (last && last.day === day) {
      last.entries.push(entry);
    } else {
      days.push({ day, entries: [entry] });
    }
  }
  return days;
}

export interface HistoryFilter {
  kind?: HistoryKind;
  topicId?: TopicId;
}

export function filterHistory(entries: readonly HistoryEntry[], filter: HistoryFilter): HistoryEntry[] {
  return entries.filter(
    (entry) =>
      (filter.kind === undefined || entry.kind === filter.kind) &&
      (filter.topicId === undefined || entry.topicId === filter.topicId),
  );
}
