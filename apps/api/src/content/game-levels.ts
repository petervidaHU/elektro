import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { powerDefence } from "@elektro/shared";

/**
 * Power-defence level files (docs/POWER_DEFENCE.md §7.2, PD2):
 *
 *     content/games/power-defence/levels/<levelId>.json
 *
 * Each file is parsed with the shared `levelSchema` and checked with
 * `checkLevel` (job-spec ranges, safe cable options, a solvable reference
 * design). `content:check` fails on any issue, so a broken or unsafe level
 * never reaches a student.
 */
export interface LevelFileIssue {
  /** File name relative to the levels root. */
  path: string;
  code: "bad-json" | "invalid-schema" | "id-mismatch" | powerDefence.LevelIssueCode | powerDefence.BalanceIssueCode;
  detail?: string;
}

export function loadLevelFiles(root: string): { levels: powerDefence.Level[]; issues: LevelFileIssue[] } {
  const levels: powerDefence.Level[] = [];
  const issues: LevelFileIssue[] = [];
  if (!existsSync(root)) return { levels, issues };

  for (const name of readdirSync(root).filter((file) => file.endsWith(".json")).sort()) {
    let raw: unknown;
    try {
      raw = JSON.parse(readFileSync(join(root, name), "utf8"));
    } catch (error) {
      issues.push({ path: name, code: "bad-json", detail: (error as Error).message });
      continue;
    }
    const parsed = powerDefence.levelSchema.safeParse(raw);
    if (!parsed.success) {
      for (const issue of parsed.error.issues) {
        issues.push({ path: name, code: "invalid-schema", detail: `${issue.path.join(".")}: ${issue.message}` });
      }
      continue;
    }
    const level = parsed.data;
    if (name !== `${level.id}.json`) issues.push({ path: name, code: "id-mismatch", detail: level.id });
    const levelIssues = powerDefence.checkLevel(level);
    for (const issue of levelIssues) {
      issues.push({ path: name, code: issue.code, ...(issue.detail !== undefined && { detail: issue.detail }) });
    }
    // Only a level without any issue is ever served.
    if (levelIssues.length === 0 && name === `${level.id}.json`) levels.push(level);
  }
  return { levels, issues };
}

/**
 * The campaign balance of valid levels (docs/POWER_DEFENCE.md §7.4c, PD10b):
 * rules 1, 2 and 4 are errors, rule 3 a warning. It plays every reference
 * night on several seeds, so `content:check` runs it, not the server start.
 */
export function checkLevelBalance(levels: readonly powerDefence.Level[]): {
  errors: LevelFileIssue[];
  warnings: LevelFileIssue[];
} {
  const errors: LevelFileIssue[] = [];
  const warnings: LevelFileIssue[] = [];
  for (const level of levels) {
    const result = powerDefence.checkBalance(level);
    const path = `${level.id}.json`;
    errors.push(...result.errors.map((issue) => ({ path, code: issue.code, detail: issue.detail })));
    warnings.push(...result.warnings.map((issue) => ({ path, code: issue.code, detail: issue.detail })));
  }
  return { errors, warnings };
}
