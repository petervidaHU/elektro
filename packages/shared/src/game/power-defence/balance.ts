import { dayCost, damagedCableIssues, nightIncome, partPrices } from "./campaign.js";
import { playableLevel, type Cell, type Design, type Level } from "./level.js";
import {
  MAX_NIGHT_STEPS,
  nightContext,
  startNight,
  STEP_S,
  stepNight,
  type NightAction,
  type NightContext,
  type NightState,
} from "./sim.js";

/**
 * Balance of a campaign (docs/POWER_DEFENCE.md §7.4c, PD10b): do the enemies
 * and the money grow in step?
 *
 * The reference campaign is played on a few fixed seeds by the careful player
 * below (it only handles the breakers), day by day, as a player would: each day's design is paid from the wallet, the
 * night runs, its income goes into the wallet, lost crates stay lost. A cable
 * bitten at night that the next reference day keeps is paid again (relaid).
 *
 * Rules (errors unless marked):
 *  1. each night's threat is ×1.1–1.5 the night before's;
 *  2. a night's mean income is ×1.0–1.6 what the next reference day adds;
 *  3. (warning) the day before's design, left unchanged, must not hold the night on every seed;
 *  4. every reference day is affordable and every reference night survived, on every seed.
 *
 * The sims make this too slow for every server start: `content:check` and
 * `npm run game:balance` run it, `checkLevel` does not.
 */

export const BALANCE_SEEDS: readonly number[] = [1, 2, 3, 4, 5];

export const BALANCE_LIMITS = {
  threatGrowthMin: 1.1,
  threatGrowthMax: 1.5,
  incomeToNextMin: 1.0,
  incomeToNextMax: 1.6,
} as const;

/** Total health of a night's zombies (game-only). */
export function threatOf(level: Pick<Level, "night" | "nights">, nightIndex: number): number {
  const night = level.nights[nightIndex];
  if (!night || !level.night) return 0;
  const rules = level.night;
  return night.waves.reduce((sum, wave) => sum + wave.count * (rules.zombies[wave.kind]?.health ?? 0), 0);
}

/** Damage per second of the design's turrets at rated power (game-only). */
function defenceOf(level: Level, design: Design): number {
  return design.loads.reduce((sum, load) => sum + (level.night?.turrets[load.optionId]?.damagePerS ?? 0), 0);
}

export interface SeedNight {
  seed: number;
  /** Wallet on that morning. */
  wallet: number;
  /** What the day cost: the reference day's parts (net of refunds) plus relaid cables. */
  cost: number;
  /** Bitten cables the reference day keeps, paid again. */
  repairs: number;
  /** False when the wallet could not pay the day: the seed's campaign stops. */
  affordable: boolean;
  survived: boolean;
  storeHealth: number;
  cratesSaved: number;
  income: number;
  /** Whether the day before's design, unchanged and repaired, holds this night (null on night 1). */
  previousSurvives: boolean | null;
}

export interface NightBalance {
  /** 0-based. */
  night: number;
  threat: number;
  /** Threat ÷ the night before's (null on night 1). */
  threatGrowth: number | null;
  /** Turret damage per second the reference day has. */
  defence: number;
  /** What the reference day adds to the day before's (day 1: its full price), no repairs. */
  planned: number;
  /** The seeds that reached this night. */
  seeds: SeedNight[];
  /** Mean income over the seeds that survived. */
  meanIncome: number;
  /** meanIncome ÷ the next day's planned extension (null on the last night or when the next day adds nothing). */
  incomeToNext: number | null;
}

const nightSeed = (seed: number, night: number) => seed * 1009 + night;

/** How often the careful player looks at the board, s of night time. */
export const CAREFUL_PLAYER_INTERVAL_S = 2;

/**
 * The least a player does at night, and nothing more: a circuit with a bitten
 * cable is switched off (it would trip again), any other tripped circuit is
 * reset, then the main breaker is turned back on. No load is switched.
 */
export function carefulPlayer(ctx: NightContext, state: NightState): NightAction[] {
  const bittenBreakers = new Set(state.damage.flatMap((item) => (ctx.cableBreakers[item.cableId] ?? []).slice(1)));
  const actions: NightAction[] = [];
  for (const id of ctx.breakerIds.slice(1)) {
    const breaker = state.breakers[id];
    if (bittenBreakers.has(id)) {
      if (breaker !== "off") actions.push({ kind: "breaker", breakerId: id, on: false });
    } else if (breaker === "tripped") {
      actions.push({ kind: "breaker", breakerId: id, on: true });
    }
  }
  const main = ctx.breakerIds[0]!;
  if (state.breakers[main] === "tripped") actions.push({ kind: "breaker", breakerId: main, on: true });
  return actions;
}

/** A whole night played by the careful player. */
function playNight(ctx: NightContext, seed: number): NightState {
  const every = Math.round(CAREFUL_PLAYER_INTERVAL_S / STEP_S);
  let state = startNight(ctx, seed);
  while (!state.ended && state.step < MAX_NIGHT_STEPS) {
    state = stepNight(ctx, state, state.step % every === 0 ? carefulPlayer(ctx, state) : []);
  }
  return state;
}

export function balanceReport(level: Level, seeds: readonly number[] = BALANCE_SEEDS): NightBalance[] {
  const playable = playableLevel(level);
  const { economy } = level;
  const days = level.referenceCampaign;
  const empty: Design = { circuits: [], loads: [], boxes: [], cables: [] };

  const report: NightBalance[] = level.nights.map((_, night) => ({
    night,
    threat: threatOf(level, night),
    threatGrowth: night > 0 ? threatOf(level, night) / threatOf(level, night - 1) : null,
    defence: days[night] ? defenceOf(level, days[night]) : 0,
    planned: days[night] ? dayCost(playable, economy, { owned: night > 0 ? days[night - 1]! : empty, damagedCableIds: [] }, days[night]).net : 0,
    seeds: [],
    meanIncome: 0,
    incomeToNext: null,
  }));

  for (const seed of seeds) {
    let wallet = economy.startBudget;
    let owned = empty;
    let damagedCableIds: string[] = [];
    let crates: Cell[] = level.crates.map((crate) => [crate[0], crate[1]] as Cell);

    for (let night = 0; night < level.nights.length; night++) {
      const design = days[night];
      if (!design) break;
      const prices = partPrices(playable, design);
      const relaid = damagedCableIssues({ owned, damagedCableIds }, design).map((issue) => issue.id);
      const repairs = relaid.reduce((sum, id) => sum + (prices.get(id) ?? 0), 0);
      const cost = dayCost(playable, economy, { owned, damagedCableIds }, design).net + repairs;
      const entry: SeedNight = {
        seed,
        wallet,
        cost,
        repairs,
        affordable: cost <= wallet,
        survived: false,
        storeHealth: 0,
        cratesSaved: 0,
        income: 0,
        previousSurvives: null,
      };
      report[night]!.seeds.push(entry);
      if (!entry.affordable) break;

      const state = playNight(nightContext(playable, design, { night, crates }), nightSeed(seed, night));
      const income = nightIncome(economy, state);
      Object.assign(entry, {
        survived: state.ended === "dawn",
        storeHealth: state.storeHealth,
        cratesSaved: state.crates.length,
        income: income.total,
      });
      if (night > 0) {
        const before = playNight(nightContext(playable, days[night - 1]!, { night, crates }), nightSeed(seed, night));
        entry.previousSurvives = before.ended === "dawn";
      }
      if (!entry.survived) break;

      wallet = wallet - cost + income.total;
      owned = design;
      damagedCableIds = [...new Set(state.damage.map((item) => item.cableId))];
      crates = state.crates;
    }
  }

  report.forEach((entry, night) => {
    const survived = entry.seeds.filter((run) => run.survived);
    entry.meanIncome = survived.length > 0 ? survived.reduce((sum, run) => sum + run.income, 0) / survived.length : 0;
    const next = report[night + 1];
    entry.incomeToNext = next && next.planned > 0 ? entry.meanIncome / next.planned : null;
  });
  return report;
}

export type BalanceIssueCode =
  | "balance-threat-growth"
  | "balance-income"
  | "balance-unaffordable"
  | "balance-night-lost"
  | "balance-no-growth";

export interface BalanceIssue {
  code: BalanceIssueCode;
  detail: string;
}

/** Rules 1–4 over a report; run `checkLevel` first (the reference campaign must be valid). */
export function checkBalance(
  level: Level,
  seeds: readonly number[] = BALANCE_SEEDS,
): { errors: BalanceIssue[]; warnings: BalanceIssue[] } {
  const errors: BalanceIssue[] = [];
  const warnings: BalanceIssue[] = [];
  const ratio = (value: number) => `×${value.toFixed(2)}`;

  for (const entry of balanceReport(level, seeds)) {
    const n = entry.night + 1;
    const growth = entry.threatGrowth;
    if (growth !== null && (growth < BALANCE_LIMITS.threatGrowthMin || growth > BALANCE_LIMITS.threatGrowthMax)) {
      errors.push({ code: "balance-threat-growth", detail: `night ${n}: ${ratio(growth)}` });
    }
    for (const run of entry.seeds) {
      if (!run.affordable) errors.push({ code: "balance-unaffordable", detail: `day ${n}, seed ${run.seed}: ${run.cost} > ${run.wallet}` });
      else if (!run.survived) errors.push({ code: "balance-night-lost", detail: `night ${n}, seed ${run.seed}` });
    }
    const toNext = entry.incomeToNext;
    if (toNext !== null && (toNext < BALANCE_LIMITS.incomeToNextMin || toNext > BALANCE_LIMITS.incomeToNextMax)) {
      const next = `${Math.round(entry.meanIncome / toNext)}`;
      errors.push({ code: "balance-income", detail: `night ${n}: income ${ratio(toNext)} of the next day's ${next}` });
    }
    if (entry.night > 0 && entry.seeds.length > 0 && entry.seeds.every((run) => run.previousSurvives === true)) {
      warnings.push({ code: "balance-no-growth", detail: `night ${n}: the day-${n - 1} design holds it unchanged` });
    }
  }
  return { errors, warnings };
}
