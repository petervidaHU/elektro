import { describe, expect, it } from "vitest";
import { PART_CATALOGUE, PART_CATEGORIES, catalogPart, isPlayablePart, nextLevelParts } from "./parts.js";
import { TOPIC_IDS } from "../../syllabus/topics.js";

describe("part catalogue", () => {
  it("lists every part once, in a known category, unlocking in tiers 1-6", () => {
    const ids = PART_CATALOGUE.map((part) => part.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const part of PART_CATALOGUE) {
      expect(PART_CATEGORIES).toContain(part.category);
      expect(part.unlockTier).toBeGreaterThanOrEqual(1);
      expect(part.unlockTier).toBeLessThanOrEqual(6);
      if (part.topicId) expect(TOPIC_IDS).toContain(part.topicId);
    }
  });

  it("follows the proposed unlock order (§7.4b, Q36)", () => {
    expect(catalogPart("lamp")).toMatchObject({ category: "lighting", unlockTier: 1, topicId: "lighting-circuits" });
    expect(catalogPart("heat-tower")).toMatchObject({ category: "turrets", unlockTier: 1 });
    expect(catalogPart("motor-cannon")).toMatchObject({ category: "turrets", unlockTier: 3 });
    expect(catalogPart("rcd")).toMatchObject({ category: "distribution", unlockTier: 4 });
    expect(catalogPart("insulation-tester")).toMatchObject({ category: "measuring", unlockTier: 5 });
    expect(catalogPart("ghost")).toBeUndefined();
  });

  it("knows which parts the game can place today", () => {
    expect(["lamp", "heat-tower", "mcb", "cable", "junction-box", "connector"].every(isPlayablePart)).toBe(true);
    expect(isPlayablePart("switch")).toBe(false);
    expect(isPlayablePart("ghost")).toBe(false);
  });

  it("teases the parts of the next level", () => {
    const next = nextLevelParts(3).map((part) => part.id);
    expect(next).toContain("rcd");
    expect(next).not.toContain("lamp");
    expect(next).not.toContain("insulation-tester");
    expect(nextLevelParts(6)).toEqual([]);
  });
});
