import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { POWER_DEFENCE_LEVELS_ROOT } from "../scripts/content-root.js";
import { checkLevelBalance, loadLevelFiles } from "./game-levels.js";

/* Device data and limits below are made up for the test (job spec), not from a standard. */
const level = {
  id: "fixture-level",
  tier: 1,
  topics: ["ohms-law", "power-and-energy"],
  requiresTables: [],
  grid: { width: 6, height: 6, cellLength_m: 5 },
  board: { cell: [0, 5], slots: 2 },
  supply: {
    nominalVoltage_V: 230,
    loopImpedance_ohm: 0.4,
    mainBreaker: { id: "main", rating_A: 25, overloadTripCurrent_A: 30, instantTripCurrent_A: 250 },
  },
  breakerOptions: [{ id: "b1", rating_A: 10, overloadTripCurrent_A: 13, instantTripCurrent_A: 50, cost: 5 }],
  cableOptions: [{ id: "cu-1.5", material: "copper", crossSection_mm2: 1.5, costPerCell: 1 }],
  loadOptions: [{ id: "lamp-230", kind: "lamp", power_W: 230, cost: 0 }],
  structures: [{ id: "store", kind: "store", from: [0, 5], to: [1, 5] }],
  crates: [],
  newParts: [],
  junctionBox: { cost: 2 },
  economy: { startBudget: 50, nightPay: 0, crateValue: 0, cleanBonus: 0, refundRate: 0.5 },
  referenceCampaign: [
    {
      circuits: [{ id: "c1", breakerOptionId: "b1" }],
      loads: [{ id: "l1", optionId: "lamp-230", cell: [0, 1] }],
      boxes: [],
      cables: [{ id: "k1", circuitId: "c1", cableOptionId: "cu-1.5", route: [[0, 5], [0, 1]] }],
    },
  ],
};

const folder = (files: Record<string, string>) => {
  const dir = mkdtempSync(join(tmpdir(), "pd-levels-"));
  for (const [name, content] of Object.entries(files)) writeFileSync(join(dir, name), content);
  return dir;
};

describe("loadLevelFiles", () => {
  it("loads a valid level", () => {
    const { levels, issues } = loadLevelFiles(folder({ "fixture-level.json": JSON.stringify(level) }));
    expect(issues).toEqual([]);
    expect(levels.map((l) => l.id)).toEqual(["fixture-level"]);
  });

  it("reports broken JSON, schema errors and a file name that is not the id", () => {
    const { issues } = loadLevelFiles(
      folder({
        "a.json": "{",
        "b.json": JSON.stringify({ ...level, tier: 9 }),
        "c.json": JSON.stringify(level),
      }),
    );
    expect(issues.map((issue) => [issue.path, issue.code])).toEqual([
      ["a.json", "bad-json"],
      ["b.json", "invalid-schema"],
      ["c.json", "id-mismatch"],
    ]);
  });

  it("reports an unsafe level (checkLevel)", () => {
    const unsafe = { ...level, loadOptions: [{ ...level.loadOptions[0], power_W: 2300 }] };
    const { issues } = loadLevelFiles(folder({ "fixture-level.json": JSON.stringify(unsafe) }));
    expect(issues.map((issue) => issue.code)).toContain("unsafe-cable-option");
  });

  it("returns nothing for a missing folder", () => {
    expect(loadLevelFiles(join(tmpdir(), "does-not-exist-pd"))).toEqual({ levels: [], issues: [] });
  });
});

describe("bundled power-defence levels", () => {
  it("pass the level check", () => {
    expect(loadLevelFiles(POWER_DEFENCE_LEVELS_ROOT).issues).toEqual([]);
  });

  it("pass the balance check (PD10b)", () => {
    expect(checkLevelBalance(loadLevelFiles(POWER_DEFENCE_LEVELS_ROOT).levels).errors).toEqual([]);
  });
});
