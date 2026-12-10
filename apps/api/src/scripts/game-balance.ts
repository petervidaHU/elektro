import { powerDefence } from "@elektro/shared";
import { loadLevelFiles } from "../content/game-levels.js";
import { POWER_DEFENCE_LEVELS_ROOT } from "./content-root.js";

/**
 * Balance report of the power-defence campaigns (docs/POWER_DEFENCE.md §7.4c, PD10b):
 *
 *     npm run game:balance [-- <levelId>]
 *
 * Plays each level's reference campaign on the balance seeds without taps and
 * prints per night: the threat and its growth, the reference defence, what the
 * day adds, the wallet, cost, store and crates per seed, and the income against
 * the next day. Ends with the rule check; exits 1 on an error.
 */
const only = process.argv[2];
const { levels, issues } = loadLevelFiles(POWER_DEFENCE_LEVELS_ROOT);
for (const issue of issues) console.error(`${issue.path}: ${issue.code}${issue.detail ? ` (${issue.detail})` : ""}`);
const selected = levels.filter((level) => !only || level.id === only);
if (only && selected.length === 0) {
  console.error(`No valid level "${only}".`);
  process.exit(1);
}

const fixed = (value: number | null, digits = 2) => (value === null ? "–" : value.toFixed(digits));
const { BALANCE_LIMITS: limits } = powerDefence;
let failed = issues.length > 0;

for (const level of selected) {
  console.log(`\n${level.id}: ${level.nights.length} night(s), economy ${JSON.stringify(level.economy)}`);
  console.log(
    `Rules: threat ×${limits.threatGrowthMin}–${limits.threatGrowthMax} per night; income ×${limits.incomeToNextMin}–${limits.incomeToNextMax} of the next day's extension`,
  );
  for (const night of powerDefence.balanceReport(level)) {
    console.log(
      `\nNight ${night.night + 1}: threat ${night.threat} (×${fixed(night.threatGrowth)}), defence ${night.defence}/s, ` +
        `day adds ${night.planned}, mean income ${fixed(night.meanIncome, 1)} (×${fixed(night.incomeToNext)} of the next day)`,
    );
    for (const run of night.seeds) {
      const result = !run.affordable ? "CANNOT PAY" : run.survived ? "survived" : "LOST";
      const previous = run.previousSurvives === null ? "" : `, day before's design ${run.previousSurvives ? "holds" : "falls"}`;
      console.log(
        `  seed ${run.seed}: wallet ${run.wallet}, cost ${run.cost}${run.repairs ? ` (repairs ${run.repairs})` : ""}, ${result}, ` +
          `store ${Math.max(0, Math.round(run.storeHealth))}, crates ${run.cratesSaved}, income ${run.income}${previous}`,
      );
    }
  }
  const { errors, warnings } = powerDefence.checkBalance(level);
  for (const warning of warnings) console.log(`warning: ${warning.code} (${warning.detail})`);
  for (const error of errors) console.error(`error: ${error.code} (${error.detail})`);
  if (errors.length === 0) console.log("\nBalance OK");
  failed ||= errors.length > 0;
}
process.exit(failed ? 1 : 0);
