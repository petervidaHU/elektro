import { z } from "zod";
import { routeCells, routeSteps, type Cell, type Design, type PlayableLevel } from "./level.js";
import type { NightState } from "./sim.js";

/**
 * Power-defence campaign: several nights on the same yard (docs/POWER_DEFENCE.md
 * §7.4c, PD10a, Q47).
 *
 * The installation stays from one day to the next. Each day the player pays
 * only for the parts that are new that day; removing a part bought on an
 * earlier day refunds `refundRate` of its price (a damaged cable refunds
 * nothing). After a survived night the wallet grows by the night's income:
 * night pay + saved crates × crate value + a bonus when no breaker tripped
 * on overload. Crates carried off are gone for the rest of the campaign.
 * Bitten cables stay damaged and block power-on until removed or relaid.
 * A lost night is retried from its morning.
 *
 * Every number here is game-only (§3), never an electrical quantity.
 */

const money = z.number().int().min(0).max(100_000);
export const economySchema = z.object({
  /** Wallet on day 1. */
  startBudget: money,
  /** Paid after every survived night. */
  nightPay: money,
  /** Paid per crate still standing at dawn. */
  crateValue: money,
  /** Paid when no breaker tripped on overload all night. */
  cleanBonus: money,
  /** Share of an earlier day's part's price refunded when it is removed. */
  refundRate: z.number().min(0).max(1),
});
export type Economy = z.infer<typeof economySchema>;

/** The morning of a campaign day: what the player starts building from. */
export interface CampaignDay {
  /** 0-based index of the night this day leads to. */
  night: number;
  wallet: number;
  /** The design switched on the night before (empty on day 1). */
  owned: Design;
  /** Cables bitten the night before: they must be removed or relaid. */
  damagedCableIds: string[];
  /** Crates still in the yard. */
  crates: Cell[];
}

const emptyDesign = (): Design => ({ circuits: [], loads: [], boxes: [], cables: [] });

export function startCampaign(level: Pick<PlayableLevel, "crates">, economy: Economy): CampaignDay {
  return {
    night: 0,
    wallet: economy.startBudget,
    owned: emptyDesign(),
    damagedCableIds: [],
    crates: level.crates.map((crate) => [crate[0], crate[1]] as Cell),
  };
}

/**
 * Price of every part of a design, by part id (design ids are unique across
 * kinds). The sum equals `designCost`. Connectors are free (Q39).
 */
export function partPrices(level: PlayableLevel, design: Design): Map<string, number> {
  const price = <T extends { id: string; cost: number }>(options: readonly T[], id: string) =>
    options.find((option) => option.id === id)?.cost ?? 0;
  const prices = new Map<string, number>();
  for (const circuit of design.circuits) prices.set(circuit.id, price(level.breakerOptions, circuit.breakerOptionId));
  for (const load of design.loads) prices.set(load.id, price(level.loadOptions, load.optionId));
  for (const box of design.boxes) prices.set(box.id, level.junctionBox.cost);
  for (const cable of design.cables) {
    const option = level.cableOptions.find((item) => item.id === cable.cableOptionId);
    prices.set(cable.id, option ? option.costPerCell * routeSteps(cable.route) : 0);
  }
  return prices;
}

/**
 * What identifies a part as "the same one" from one day to the next: its id
 * and everything that went into its price or place. A box's connectors are
 * left out, so rewiring a box is free. A cable's route is compared cell by
 * cell, so the same path drawn with other waypoints is the same cable.
 */
function partSignatures(design: Design): Map<string, string> {
  const signatures = new Map<string, string>();
  for (const c of design.circuits) signatures.set(c.id, JSON.stringify(["circuit", c.breakerOptionId]));
  for (const l of design.loads) signatures.set(l.id, JSON.stringify(["load", l.optionId, l.cell]));
  for (const b of design.boxes) signatures.set(b.id, JSON.stringify(["box", b.cell]));
  for (const c of design.cables) {
    signatures.set(c.id, JSON.stringify(["cable", c.cableOptionId, c.circuitId ?? null, routeCells(c.route)]));
  }
  return signatures;
}

export interface DayCost {
  /** Price of the parts that are new today. */
  spent: number;
  /** Refund for the earlier days' parts removed today. */
  refund: number;
  /** spent − refund: what leaves the wallet (negative: money comes back). */
  net: number;
  newPartIds: string[];
  removedPartIds: string[];
}

/**
 * What building `design` costs on a day that started from `day.owned`. A part
 * that changed (moved, rerouted, another option) counts as removed and bought
 * again.
 */
export function dayCost(
  level: PlayableLevel,
  economy: Economy,
  day: Pick<CampaignDay, "owned" | "damagedCableIds">,
  design: Design,
): DayCost {
  const before = partSignatures(day.owned);
  const after = partSignatures(design);
  const ownedPrices = partPrices(level, day.owned);
  const prices = partPrices(level, design);
  const damaged = new Set(day.damagedCableIds);

  const newPartIds = [...after].filter(([id, signature]) => before.get(id) !== signature).map(([id]) => id);
  const removedPartIds = [...before].filter(([id, signature]) => after.get(id) !== signature).map(([id]) => id);
  const spent = newPartIds.reduce((sum, id) => sum + (prices.get(id) ?? 0), 0);
  const refund = removedPartIds.reduce(
    (sum, id) => sum + (damaged.has(id) ? 0 : Math.floor((ownedPrices.get(id) ?? 0) * economy.refundRate)),
    0,
  );
  return { spent, refund, net: spent - refund, newPartIds, removedPartIds };
}

export interface CampaignIssue {
  code: "cable-damaged";
  id: string;
}

/** A cable bitten last night and kept exactly as it was: power-on stays locked (§7.4c). */
export function damagedCableIssues(day: Pick<CampaignDay, "owned" | "damagedCableIds">, design: Design): CampaignIssue[] {
  const before = partSignatures(day.owned);
  const after = partSignatures(design);
  return day.damagedCableIds
    .filter((id) => before.has(id) && after.get(id) === before.get(id))
    .map((id) => ({ code: "cable-damaged" as const, id }));
}

export interface NightIncome {
  nightPay: number;
  cratesSaved: number;
  cratePay: number;
  cleanBonus: number;
  total: number;
}

/**
 * Income of a night. Only an overload trip loses the clean bonus: a trip on a
 * short circuit or an earth fault is the protection doing its job, and the
 * game must never teach that such a trip is a failure.
 */
export function nightIncome(economy: Economy, state: Pick<NightState, "ended" | "crates" | "events">): NightIncome {
  if (state.ended !== "dawn") return { nightPay: 0, cratesSaved: 0, cratePay: 0, cleanBonus: 0, total: 0 };
  const cratesSaved = state.crates.length;
  const cratePay = cratesSaved * economy.crateValue;
  const overload = state.events.some((event) => event.kind === "trip" && event.cause === "overload");
  const cleanBonus = overload ? 0 : economy.cleanBonus;
  return { nightPay: economy.nightPay, cratesSaved, cratePay, cleanBonus, total: economy.nightPay + cratePay + cleanBonus };
}

export interface NightResult {
  status: "active" | "won" | "lost";
  cost: DayCost;
  income: NightIncome;
  /** The next morning; after a lost night the same morning again (retry); null once won. */
  next: CampaignDay | null;
}

/**
 * Closes a campaign day: the design switched on that day and the night's
 * final state give the next morning. Throws if the design was more than the
 * wallet could pay or the night has not ended (the server checks both before).
 */
export function afterNight(
  level: PlayableLevel,
  economy: Economy,
  nightCount: number,
  day: CampaignDay,
  design: Design,
  state: Pick<NightState, "ended" | "crates" | "events" | "damage">,
): NightResult {
  if (!state.ended) throw new Error("campaign: the night has not ended");
  const cost = dayCost(level, economy, day, design);
  if (cost.net > day.wallet) throw new Error("campaign: the design costs more than the wallet");
  const income = nightIncome(economy, state);

  if (state.ended !== "dawn") return { status: "lost", cost, income, next: day };
  if (day.night + 1 >= nightCount) return { status: "won", cost, income, next: null };
  return {
    status: "active",
    cost,
    income,
    next: {
      night: day.night + 1,
      wallet: day.wallet - cost.net + income.total,
      owned: design,
      damagedCableIds: [...new Set(state.damage.map((item) => item.cableId))],
      crates: state.crates.map((crate) => [crate[0], crate[1]] as Cell),
    },
  };
}
