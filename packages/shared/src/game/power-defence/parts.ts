import type { TopicId } from "../../syllabus/topics.js";

/**
 * The parts catalogue of the power-defence game (docs/POWER_DEFENCE.md §7.4b):
 * every part the library will ever hold, its category and the level tier that
 * unlocks it. The unlock order is the proposal in §7.4b and still open (Q36).
 *
 * Game-only data: no electrical value lives here. A part's ratings, power and
 * price always come from the level file (class B) or verified reference data.
 */
export const PART_CATEGORIES = [
  "structures",
  "sources",
  "distribution",
  "wiring",
  "lighting",
  "turrets",
  "measuring",
] as const;
export type PartCategory = (typeof PART_CATEGORIES)[number];

export interface CatalogPart {
  id: string;
  category: PartCategory;
  unlockTier: number;
  /** The theory behind the part: its card links to this topic. */
  topicId?: TopicId;
}

export const PART_CATALOGUE: readonly CatalogPart[] = [
  // Tier 1
  { id: "service-connection", category: "sources", unlockTier: 1, topicId: "service-connection-and-metering" },
  { id: "board", category: "distribution", unlockTier: 1, topicId: "distribution-boards" },
  { id: "mcb", category: "distribution", unlockTier: 1, topicId: "overcurrent-protection" },
  { id: "cable", category: "wiring", unlockTier: 1, topicId: "conductors-and-cross-section" },
  { id: "junction-box", category: "wiring", unlockTier: 1, topicId: "cables-and-cable-laying" },
  { id: "connector", category: "wiring", unlockTier: 1, topicId: "cables-and-cable-laying" },
  { id: "lamp", category: "lighting", unlockTier: 1, topicId: "lighting-circuits" },
  { id: "switch", category: "lighting", unlockTier: 1, topicId: "lighting-circuits" },
  { id: "heat-tower", category: "turrets", unlockTier: 1, topicId: "power-and-energy" },
  { id: "store", category: "structures", unlockTier: 1 },
  { id: "crates", category: "structures", unlockTier: 1 },
  { id: "wall", category: "structures", unlockTier: 1 },
  { id: "fence", category: "structures", unlockTier: 1 },
  // Tier 2
  { id: "two-way-switch", category: "lighting", unlockTier: 2, topicId: "lighting-circuits" },
  { id: "warehouse", category: "structures", unlockTier: 2 },
  { id: "gate", category: "structures", unlockTier: 2 },
  { id: "sandbags", category: "structures", unlockTier: 2 },
  // Tier 3
  { id: "motion-sensor", category: "lighting", unlockTier: 3, topicId: "lighting-circuits" },
  { id: "twilight-switch", category: "lighting", unlockTier: 3, topicId: "public-lighting" },
  { id: "floodlight", category: "lighting", unlockTier: 3, topicId: "public-lighting" },
  { id: "generator", category: "sources", unlockTier: 3, topicId: "temporary-site-supply" },
  { id: "motor-cannon", category: "turrets", unlockTier: 3, topicId: "electric-motors" },
  { id: "motor-shutter", category: "structures", unlockTier: 3, topicId: "electric-motors" },
  { id: "motor-gate", category: "structures", unlockTier: 3, topicId: "electric-motors" },
  { id: "container", category: "structures", unlockTier: 3 },
  { id: "loading-dock", category: "structures", unlockTier: 3 },
  // Tier 4
  { id: "rcd", category: "distribution", unlockTier: 4, topicId: "rcd-protection" },
  { id: "outdoor-socket", category: "distribution", unlockTier: 4, topicId: "rcd-protection" },
  { id: "portable-floodlight", category: "lighting", unlockTier: 4, topicId: "public-lighting" },
  { id: "emergency-light", category: "lighting", unlockTier: 4, topicId: "lighting-circuits" },
  { id: "electric-fence", category: "structures", unlockTier: 4, topicId: "shock-protection" },
  // Tier 5
  { id: "insulation-tester", category: "measuring", unlockTier: 5, topicId: "insulation-resistance" },
  { id: "continuity-tester", category: "measuring", unlockTier: 5, topicId: "continuity-of-pe" },
  { id: "loop-tester", category: "measuring", unlockTier: 5, topicId: "loop-impedance" },
  { id: "rcd-tester", category: "measuring", unlockTier: 5, topicId: "rcd-testing" },
  { id: "lockout-padlock", category: "measuring", unlockTier: 5, topicId: "isolation-procedure" },
  // Tier 6
  { id: "three-phase-connection", category: "sources", unlockTier: 6, topicId: "three-phase-systems" },
  { id: "sub-board", category: "distribution", unlockTier: 6, topicId: "distribution-boards" },
  { id: "pv-inverter", category: "sources", unlockTier: 6, topicId: "photovoltaic-systems" },
  { id: "battery-storage", category: "sources", unlockTier: 6, topicId: "photovoltaic-systems" },
  { id: "three-phase-cannon", category: "turrets", unlockTier: 6, topicId: "three-phase-systems" },
];

export const catalogPart = (id: string): CatalogPart | undefined => PART_CATALOGUE.find((part) => part.id === id);

/**
 * Parts the build mode can place today (PD3b). The others are drawn as map
 * pieces (store, crates, walls), or wait for their PD task.
 */
const PLAYABLE_PARTS: ReadonlySet<string> = new Set(["lamp", "heat-tower", "mcb", "cable", "junction-box", "connector"]);

export const isPlayablePart = (id: string) => PLAYABLE_PARTS.has(id);

/** The parts the next tier unlocks: shown locked in the library, as a preview. */
export const nextLevelParts = (tier: number): CatalogPart[] =>
  PART_CATALOGUE.filter((part) => part.unlockTier === tier + 1);
