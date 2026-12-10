import { z } from "zod";
import { createRng } from "../../practice/rng.js";
import { solveCircuit, type CableRun, type Fault, type Network } from "./circuit.js";
import { CalculationInputError } from "../../calc/voltage-drop.js";
import {
  buildNetwork,
  checkDesign,
  circuitBreakerId,
  inArea,
  routeCells,
  routeSteps,
  sameCell,
  TURRET_KINDS,
  type Cell,
  type Design,
  type LoadKind,
  type Night,
  type PlayableLevel,
  type ZombieKind,
} from "./level.js";
import { analyseWiring, type WiringFaultKind } from "./wiring.js";

/**
 * The night (docs/POWER_DEFENCE.md §2, §3, PD4): a pure, seeded, fixed-step
 * simulation. The same level, design, seed and tap log always give the same
 * night, so the server replays the client's taps to get the outcome it stores.
 *
 * Electrical rules (all numbers from the solver, §3):
 * - Every load gets its delivered power share P_delivered / P_rated (0 when
 *   its breaker is open, the wiring does not feed it, or it is switched off).
 *   A lamp lights a radius that grows with √share (lit area ∝ power); a
 *   turret's damage rate grows with its share. Both are game-only quantities.
 * - Faults: short circuits and earth faults wired at power-on (`wiring.ts`)
 *   and cables bitten through at night (a line-to-neutral short circuit at
 *   that point of the cable). The solver gives the fault current and the
 *   breakers whose instant tripping current it reaches: they trip at once.
 * - Overload: a breaker whose current (loads plus any uncleared fault current)
 *   reaches its overload tripping current trips after the level's
 *   `overloadTripDelay_s`, a stated game simplification (§7.1). Simplification:
 *   load currents are taken at nominal voltage and do not change with faults.
 * - The circuit is re-solved only when something electrical changes.
 *
 * Game rules (game-only numbers from the level's `night`):
 * - Walkers go for the nearest crate or the store along the grid (walls,
 *   fences, the store and crates block the way). At a crate they carry it off
 *   after the level's carry time (burnt meanwhile, the crate stays);
 *   at the store they damage it until burnt. A destroyed store ends the night.
 * - Cable biters go for the nearest exposed cable cell (not under a structure,
 *   not the board), bite it through, then go on like walkers.
 * - Turrets burn the nearest zombie in range that a lamp lights: zombies in
 *   the dark are invisible to them.
 */

/** Fixed time step, s (20 steps a second). */
export const STEP_S = 0.05;
/** Zombies of one wave enter one after the other, this far apart, s. */
const SPAWN_SPACING_S = 0.8;

export type BreakerState = "on" | "tripped" | "off";

export type NightAction =
  | { kind: "breaker"; breakerId: string; on: boolean }
  | { kind: "load"; loadId: string; on: boolean };

/** A tap and the step it happened on: the log the server replays. */
export interface LoggedAction {
  step: number;
  action: NightAction;
}

const idText = z.string().min(1).max(60);
/** The tap log the client posts at dawn (validated before the server replays it). */
export const nightLogSchema = z
  .array(
    z.object({
      step: z.number().int().min(0).max(12_000),
      action: z.discriminatedUnion("kind", [
        z.object({ kind: z.literal("breaker"), breakerId: idText, on: z.boolean() }),
        z.object({ kind: z.literal("load"), loadId: idText, on: z.boolean() }),
      ]),
    }),
  )
  .max(2000);

export type TripCause = WiringFaultKind | "overload";

export type NightEvent =
  | { t_s: number; kind: "wave"; index: number }
  | { t_s: number; kind: "trip"; breakerId: string; cause: TripCause }
  | { t_s: number; kind: "cable-bitten"; cableId: string }
  | { t_s: number; kind: "crate-taken" }
  | { t_s: number; kind: "store-destroyed" }
  | { t_s: number; kind: "dawn" };

export interface Zombie {
  id: number;
  kind: ZombieKind;
  /** Position in cell units; the centre of cell (i, j) is (i + 0.5, j + 0.5). */
  x: number;
  y: number;
  cell: Cell;
  next: Cell | null;
  health: number;
  /** A cable biter that has bitten goes on as a walker. */
  mode: "walk" | "bite" | "attack" | "hungry" | "carry";
  /** Time left of a bite or of carrying a crate off, s. */
  biteLeft_s: number;
  /** The crate being carried off. */
  crate: Cell | null;
}

export interface CableDamage {
  cableId: string;
  /** Share of the cable's length from its start, 0..1. */
  position: number;
  cell: Cell;
}

export interface NightState {
  step: number;
  spawnPlan: { at_s: number; kind: ZombieKind; cell: Cell }[];
  spawned: number;
  wavesAnnounced: number;
  zombies: Zombie[];
  nextZombieId: number;
  crates: Cell[];
  storeHealth: number;
  breakers: Record<string, BreakerState>;
  /** Seconds each breaker has carried an overload current. */
  overload_s: Record<string, number>;
  loadsOff: string[];
  damage: CableDamage[];
  /** Delivered power share per load, 0..1. */
  power: Record<string, number>;
  /** Current through each breaker, A (loads plus uncleared fault current). */
  current: Record<string, number>;
  killed: number;
  /** Which zombie each turret burnt on the last step (for drawing the beam). */
  firing: Record<string, number>;
  events: NightEvent[];
  ended: false | "dawn" | "store-destroyed";
}

/** What does not change during a night: built once per level and design. */
export interface NightContext {
  level: PlayableLevel;
  design: Design;
  night: Night;
  network: Network;
  /** Loads the junction-box wiring feeds. */
  wiredLoadIds: ReadonlySet<string>;
  wiringFaults: { cableId: string; kind: WiringFaultKind }[];
  loads: { id: string; optionId: string; kind: LoadKind; cell: Cell; power_W: number }[];
  /** Cable cells a biter can reach: not the board, not under a structure. */
  exposed: { cableId: string; cell: Cell; position: number }[];
  /** Breaker ids: the main breaker first, then the circuits in order. */
  breakerIds: string[];
  /** Which breakers a fault on each cable flows through (its circuit's and the main). */
  cableBreakers: Record<string, string[]>;
}

export interface NightOptions {
  /** 0-based index into the level's nights (default: the first). */
  night?: number;
  /** Crates still in the yard (default: the level's); lost crates stay lost (§7.4c). */
  crates?: readonly Cell[];
}

/**
 * Everything a night is played with. The design may cost more than the start
 * budget (later campaign days are paid from the wallet, campaign.ts); any other
 * design issue throws.
 */
export function nightContext(playable: PlayableLevel, design: Design, options: NightOptions = {}): NightContext {
  const index = options.night ?? 0;
  const waves = playable.nights[index];
  if (!playable.night || !waves) throw new Error(`level ${playable.id} has no night ${index + 1}`);
  const blocking = checkDesign(playable, design).filter((issue) => issue.code !== "over-budget");
  if (blocking.length > 0) throw new CalculationInputError(`design: ${blocking.map((issue) => issue.code).join(", ")}`);
  const level: PlayableLevel = options.crates
    ? { ...playable, crates: options.crates.map((crate) => [crate[0], crate[1]] as Cell) }
    : playable;
  const { network } = buildNetwork(level, design, { preview: true });
  const wiring = analyseWiring(level, design);
  const loads = design.loads.flatMap((load) => {
    const option = level.loadOptions.find((item) => item.id === load.optionId);
    return option ? [{ id: load.id, optionId: option.id, kind: option.kind, cell: load.cell, power_W: option.power_W }] : [];
  });

  const exposed = design.cables.flatMap((cable) => {
    const cells = routeCells(cable.route);
    const steps = routeSteps(cable.route);
    return cells.flatMap((cell, index) =>
      sameCell(cell, level.board.cell) || level.structures.some((structure) => inArea(structure, cell))
        ? []
        : [{ cableId: cable.id, cell, position: steps > 0 ? index / steps : 1 }],
    );
  });

  const mainId = level.supply.mainBreaker.id;
  const cableBreakers: Record<string, string[]> = {};
  const mark = (runs: readonly CableRun[], breakerId: string) => {
    for (const run of runs) {
      cableBreakers[run.id] = [mainId, breakerId];
      mark(run.next, breakerId);
    }
  };
  network.circuits.forEach((circuit) => mark(circuit.cables, circuit.breaker.id));

  return {
    level,
    design,
    night: { ...playable.night, ...waves },
    network,
    wiredLoadIds: new Set(Object.entries(wiring.loads).filter(([, load]) => load.energised).map(([id]) => id)),
    wiringFaults: wiring.faults.map((fault) => ({ cableId: fault.cableId, kind: fault.kind })),
    loads,
    exposed,
    breakerIds: [mainId, ...design.circuits.map((circuit) => circuitBreakerId(circuit.id))],
    cableBreakers,
  };
}

// ---- start -------------------------------------------------------------------

/** Cells on the yard's edge where zombies can enter. */
function edgeCells(ctx: NightContext): Cell[] {
  const { width, height } = ctx.level.grid;
  const cells: Cell[] = [];
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const edge = x === 0 || y === 0 || x === width - 1 || y === height - 1;
      if (edge && !isBlocked(ctx, ctx.level.crates, [x, y])) cells.push([x, y]);
    }
  }
  return cells;
}

export function startNight(ctx: NightContext, seed: number): NightState {
  const rng = createRng(seed);
  const edges = edgeCells(ctx);
  const spawnPlan = [...ctx.night.waves]
    .sort((a, b) => a.at_s - b.at_s)
    .flatMap((wave) =>
      Array.from({ length: wave.count }, (_, index) => ({
        at_s: wave.at_s + index * SPAWN_SPACING_S,
        kind: wave.kind,
        cell: rng.pick(edges),
      })),
    )
    .sort((a, b) => a.at_s - b.at_s);

  const state: NightState = {
    step: 0,
    spawnPlan,
    spawned: 0,
    wavesAnnounced: 0,
    zombies: [],
    nextZombieId: 1,
    crates: ctx.level.crates.map((crate) => [crate[0], crate[1]] as Cell),
    storeHealth: ctx.night.storeHealth,
    breakers: Object.fromEntries(ctx.breakerIds.map((id) => [id, "on" as BreakerState])),
    overload_s: Object.fromEntries(ctx.breakerIds.map((id) => [id, 0])),
    loadsOff: [],
    damage: [],
    power: {},
    current: {},
    killed: 0,
    firing: {},
    events: [],
    ended: false,
  };
  return electrify(ctx, state, 0);
}

/** Puts a zombie on a cell (waves use it; tests too). */
export function spawnZombie(ctx: NightContext, state: NightState, kind: ZombieKind, cell: Cell): NightState {
  const data = ctx.night.zombies[kind];
  if (!data) return state;
  const zombie: Zombie = {
    id: state.nextZombieId,
    kind,
    x: cell[0] + 0.5,
    y: cell[1] + 0.5,
    cell,
    next: null,
    health: data.health,
    mode: kind === "cable-biter" ? "hungry" : "walk",
    biteLeft_s: data.biteTime_s ?? 0,
    crate: null,
  };
  return { ...state, zombies: [...state.zombies, zombie], nextZombieId: state.nextZombieId + 1 };
}

// ---- electrical --------------------------------------------------------------

/** The network with each load drawing its rated power or nothing. */
function withLoadPower(network: Network, isOn: (loadId: string) => boolean): Network {
  const run = (cable: CableRun): CableRun => ({
    ...cable,
    loads: cable.loads.map((load) => (isOn(load.id) ? load : { ...load, power_W: 0 })),
    next: cable.next.map(run),
  });
  return { ...network, circuits: network.circuits.map((circuit) => ({ ...circuit, cables: circuit.cables.map(run) })) };
}

/**
 * Re-solves the circuit for the current breakers, loads and faults. Breakers
 * a fault trips instantly open at once (and the circuit is solved again);
 * the power shares and breaker currents are stored in the state.
 */
function electrify(ctx: NightContext, state: NightState, t_s: number): NightState {
  const breakers = { ...state.breakers };
  const events = [...state.events];
  const network = withLoadPower(
    ctx.network,
    (id) => ctx.wiredLoadIds.has(id) && !state.loadsOff.includes(id),
  );
  const faults: (Fault & { kind: WiringFaultKind })[] = [
    ...ctx.wiringFaults.map((fault) => ({ cableId: fault.cableId, kind: fault.kind })),
    ...state.damage.map((damage) => ({ cableId: damage.cableId, position: damage.position, kind: "short-circuit" as const })),
  ];

  // Each pass can only open breakers, so this ends within one pass per breaker.
  for (let pass = 0; pass <= ctx.breakerIds.length; pass++) {
    const open = ctx.breakerIds.filter((id) => breakers[id] !== "on");
    const solved = solveCircuit(network, { openBreakers: open, faults });
    const tripping = new Map<string, WiringFaultKind>();
    solved.faults.forEach((fault, index) => {
      for (const id of fault.tripping) if (!tripping.has(id)) tripping.set(id, faults[index]!.kind);
    });
    if (tripping.size > 0) {
      for (const [id, cause] of tripping) {
        breakers[id] = "tripped";
        events.push({ t_s, kind: "trip", breakerId: id, cause });
      }
      continue;
    }

    const current: Record<string, number> = {};
    for (const id of ctx.breakerIds) current[id] = solved.breakers[id]?.current_A ?? 0;
    solved.faults.forEach((fault) => {
      if (!fault.energised) return;
      for (const id of ctx.cableBreakers[fault.cableId] ?? []) current[id] = (current[id] ?? 0) + fault.shortCircuitCurrent_A;
    });
    const power: Record<string, number> = {};
    for (const load of ctx.loads) {
      const solution = solved.loads[load.id];
      power[load.id] = solution?.energised && solution.current_A > 0 ? solution.deliveredPower_W / load.power_W : 0;
    }
    return { ...state, breakers, events, power, current };
  }
  throw new Error("trip cascade did not settle");
}

/** Lit radius of a lamp in cells: the level's radius at rated power, scaled by √(delivered share). */
export function lampRadius(ctx: NightContext, state: NightState, loadId: string): number {
  const share = state.power[loadId] ?? 0;
  return share > 0 ? ctx.night.lamp.radius_cells * Math.sqrt(share) : 0;
}

const centre = (cell: Cell) => [cell[0] + 0.5, cell[1] + 0.5] as const;
const distance = (ax: number, ay: number, bx: number, by: number) => Math.hypot(ax - bx, ay - by);

/** Is a point lit by any lamp? */
export function isLit(ctx: NightContext, state: NightState, x: number, y: number): boolean {
  return ctx.loads.some((load) => {
    if (load.kind !== "lamp") return false;
    const radius = lampRadius(ctx, state, load.id);
    const [cx, cy] = centre(load.cell);
    return radius > 0 && distance(x, y, cx, cy) <= radius;
  });
}

// ---- movement ----------------------------------------------------------------

function isBlocked(ctx: NightContext, crates: readonly Cell[], cell: Cell): boolean {
  return (
    ctx.level.structures.some((structure) => inArea(structure, cell)) || crates.some((crate) => sameCell(crate, cell))
  );
}

const NEIGHBOURS: readonly Cell[] = [
  [0, -1],
  [1, 0],
  [0, 1],
  [-1, 0],
];

/**
 * Grid distances to the goals (breadth-first). Goal cells are 0; the way
 * leads through unblocked cells only. Goals may be blocked cells (crates,
 * the store): a zombie then stops next to them, at distance 1.
 */
function distances(ctx: NightContext, crates: readonly Cell[], goals: readonly Cell[]): Int32Array {
  const { width, height } = ctx.level.grid;
  const field = new Int32Array(width * height).fill(-1);
  const queue: number[] = [];
  for (const goal of goals) {
    const index = goal[1] * width + goal[0];
    if (field[index] === -1) {
      field[index] = 0;
      queue.push(index);
    }
  }
  for (let head = 0; head < queue.length; head++) {
    const index = queue[head]!;
    const x = index % width;
    const y = (index - x) / width;
    for (const [dx, dy] of NEIGHBOURS) {
      const nx = x + dx;
      const ny = y + dy;
      if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
      const next = ny * width + nx;
      if (field[next] !== -1 || isBlocked(ctx, crates, [nx, ny])) continue;
      field[next] = field[index]! + 1;
      queue.push(next);
    }
  }
  return field;
}

function storeCells(ctx: NightContext): Cell[] {
  return ctx.level.structures
    .filter((structure) => structure.kind === "store")
    .flatMap((store) => {
      const cells: Cell[] = [];
      for (let x = store.from[0]; x <= store.to[0]; x++) for (let y = store.from[1]; y <= store.to[1]; y++) cells.push([x, y]);
      return cells;
    });
}

// ---- step --------------------------------------------------------------------

function applyAction(ctx: NightContext, state: NightState, action: NightAction): NightState {
  if (action.kind === "breaker") {
    const current = state.breakers[action.breakerId];
    if (current === undefined) return state;
    const next: BreakerState = action.on ? "on" : "off";
    if (current === next) return state;
    return {
      ...state,
      breakers: { ...state.breakers, [action.breakerId]: next },
      overload_s: { ...state.overload_s, [action.breakerId]: 0 },
    };
  }
  if (!ctx.loads.some((load) => load.id === action.loadId)) return state;
  const off = state.loadsOff.filter((id) => id !== action.loadId);
  return { ...state, loadsOff: action.on ? off : [...off, action.loadId] };
}

/** One fixed step of the night. Actions are the player's taps on this step. */
export function stepNight(ctx: NightContext, state: NightState, actions: readonly NightAction[] = []): NightState {
  if (state.ended) return state;
  const t_s = (state.step + 1) * STEP_S;
  const zombieData = ctx.night.zombies;

  // 1. Taps; anything electrical re-solves the circuit.
  let next = state;
  for (const action of actions) next = applyAction(ctx, next, action);
  let dirty = next !== state;

  // 2. Waves.
  while (next.spawned < next.spawnPlan.length && next.spawnPlan[next.spawned]!.at_s <= t_s) {
    const spawn = next.spawnPlan[next.spawned]!;
    next = { ...spawnZombie(ctx, next, spawn.kind, spawn.cell), spawned: next.spawned + 1 };
  }
  const wavesStarted = [...new Set(ctx.night.waves.map((wave) => wave.at_s))].filter((at) => at <= t_s).length;
  if (wavesStarted > next.wavesAnnounced) {
    const events = [...next.events];
    for (let index = next.wavesAnnounced; index < wavesStarted; index++) events.push({ t_s, kind: "wave", index });
    next = { ...next, events, wavesAnnounced: wavesStarted };
  }

  // 3. Zombies move, bite, carry off crates and attack the store.
  let crates = next.crates;
  let storeHealth = next.storeHealth;
  const damage = [...next.damage];
  const events = [...next.events];
  const store = storeCells(ctx);
  const walkerField = distances(ctx, crates, [...crates, ...store]);
  const bitten = (cell: Cell) => damage.some((item) => sameCell(item.cell, cell));
  // A cable cell under a crate cannot be reached.
  const targets = ctx.exposed.filter((item) => !bitten(item.cell) && !crates.some((crate) => sameCell(crate, item.cell)));
  const biterField = distances(ctx, crates, targets.map((item) => item.cell));
  const { width } = ctx.level.grid;
  const zombies: Zombie[] = [];

  for (const original of next.zombies) {
    const zombie = { ...original };
    const data = zombieData[zombie.kind]!;
    if (zombie.mode === "hungry" && targets.length === 0) zombie.mode = "walk";

    if (zombie.mode === "attack") {
      storeHealth -= data.damagePerS * STEP_S;
      zombies.push(zombie);
      continue;
    }
    if (zombie.mode === "carry") {
      const crate = zombie.crate;
      if (!crate || !crates.some((item) => sameCell(item, crate))) {
        // Another zombie got it first.
        zombie.mode = "walk";
        zombie.crate = null;
      } else {
        zombie.biteLeft_s -= STEP_S;
        if (zombie.biteLeft_s <= 1e-9) {
          // Carried off: the crate and the zombie leave the yard.
          crates = crates.filter((item) => !sameCell(item, crate));
          events.push({ t_s, kind: "crate-taken" });
          continue;
        }
      }
      zombies.push(zombie);
      continue;
    }
    if (zombie.mode === "bite") {
      zombie.biteLeft_s -= STEP_S;
      if (zombie.biteLeft_s <= 1e-9) {
        const target = ctx.exposed.find((item) => sameCell(item.cell, zombie.cell) && !bitten(item.cell));
        if (target) {
          damage.push({ cableId: target.cableId, position: target.position, cell: target.cell });
          events.push({ t_s, kind: "cable-bitten", cableId: target.cableId });
          dirty = true;
        }
        zombie.mode = "walk";
      }
      zombies.push(zombie);
      continue;
    }

    const hungry = zombie.mode === "hungry";
    const field = hungry ? biterField : walkerField;
    if (!zombie.next) {
      const here = field[zombie.cell[1] * width + zombie.cell[0]]!;
      if (hungry && here === 0) {
        zombie.mode = "bite";
        zombies.push(zombie);
        continue;
      }
      if (!hungry && here === 1) {
        const crate = NEIGHBOURS.map(([dx, dy]) => [zombie.cell[0] + dx, zombie.cell[1] + dy] as Cell).find((cell) =>
          crates.some((item) => sameCell(item, cell)),
        );
        if (crate) {
          zombie.mode = "carry";
          zombie.crate = crate;
          zombie.biteLeft_s = data.carryTime_s ?? 0;
          zombies.push(zombie);
          continue;
        }
        zombie.mode = "attack";
        zombies.push(zombie);
        continue;
      }
      if (here > 0) {
        zombie.next =
          NEIGHBOURS.map(([dx, dy]) => [zombie.cell[0] + dx, zombie.cell[1] + dy] as Cell).find(
            (cell) =>
              cell[0] >= 0 &&
              cell[1] >= 0 &&
              cell[0] < width &&
              cell[1] < ctx.level.grid.height &&
              field[cell[1] * width + cell[0]] === here - 1 &&
              (here - 1 > 0 || hungry),
          ) ?? null;
      }
    }
    if (zombie.next) {
      const [tx, ty] = centre(zombie.next);
      const gap = distance(zombie.x, zombie.y, tx, ty);
      const stride = data.speed_cellsPerS * STEP_S;
      if (gap <= stride) {
        zombie.x = tx;
        zombie.y = ty;
        zombie.cell = zombie.next;
        zombie.next = null;
      } else {
        zombie.x += ((tx - zombie.x) / gap) * stride;
        zombie.y += ((ty - zombie.y) / gap) * stride;
      }
    }
    zombies.push(zombie);
  }
  next = { ...next, zombies, crates, storeHealth, damage, events };

  // 4. The circuit, when something changed; then overload clocks.
  if (dirty || next.damage.length !== state.damage.length) next = electrify(ctx, next, t_s);
  next = overloads(ctx, next, t_s);

  // 5. Turrets burn the nearest lit zombie in range.
  next = turrets(ctx, next);

  // 6. Dawn, or the end of the store.
  next = { ...next, step: state.step + 1 };
  if (next.storeHealth <= 0) {
    return { ...next, storeHealth: 0, ended: "store-destroyed", events: [...next.events, { t_s, kind: "store-destroyed" }] };
  }
  if (t_s >= ctx.night.duration_s - 1e-9) {
    return { ...next, ended: "dawn", events: [...next.events, { t_s, kind: "dawn" }] };
  }
  return next;
}

function overloads(ctx: NightContext, state: NightState, t_s: number): NightState {
  const overload_s = { ...state.overload_s };
  const tripped: string[] = [];
  const devices = [ctx.level.supply.mainBreaker, ...ctx.network.circuits.map((circuit) => circuit.breaker)];
  for (const device of devices) {
    if (state.breakers[device.id] !== "on" || (state.current[device.id] ?? 0) < device.overloadTripCurrent_A) {
      overload_s[device.id] = 0;
      continue;
    }
    overload_s[device.id] = (overload_s[device.id] ?? 0) + STEP_S;
    if (overload_s[device.id]! >= ctx.night.overloadTripDelay_s - 1e-9) tripped.push(device.id);
  }
  if (tripped.length === 0) return { ...state, overload_s };
  const breakers = { ...state.breakers };
  const events = [...state.events];
  for (const id of tripped) {
    breakers[id] = "tripped";
    overload_s[id] = 0;
    events.push({ t_s, kind: "trip", breakerId: id, cause: "overload" });
  }
  return electrify(ctx, { ...state, breakers, events, overload_s }, t_s);
}

function turrets(ctx: NightContext, state: NightState): NightState {
  let zombies = state.zombies;
  let killed = state.killed;
  const firing: Record<string, number> = {};
  for (const load of ctx.loads) {
    if (!TURRET_KINDS.includes(load.kind)) continue;
    const share = state.power[load.id] ?? 0;
    const data = ctx.night.turrets[load.optionId];
    if (share <= 0 || !data) continue;
    const [cx, cy] = centre(load.cell);
    let target: Zombie | null = null;
    let best = Infinity;
    for (const zombie of zombies) {
      const reach = distance(cx, cy, zombie.x, zombie.y);
      if (reach <= data.range_cells && reach < best && isLit(ctx, state, zombie.x, zombie.y)) {
        best = reach;
        target = zombie;
      }
    }
    if (!target) continue;
    firing[load.id] = target.id;
    const health = target.health - data.damagePerS * share * STEP_S;
    if (health <= 1e-9) {
      zombies = zombies.filter((zombie) => zombie.id !== target!.id);
      killed += 1;
    } else {
      zombies = zombies.map((zombie) => (zombie.id === target!.id ? { ...zombie, health } : zombie));
    }
  }
  return { ...state, zombies, killed, firing };
}

// ---- replay and outcome ------------------------------------------------------

/** The most steps a night may take (10 minutes): a guard for the server's replay. */
export const MAX_NIGHT_STEPS = Math.ceil(600 / STEP_S);

/** Plays a whole night from its seed and tap log (the server's replay). */
export function runNight(ctx: NightContext, seed: number, log: readonly LoggedAction[]): NightState {
  let state = startNight(ctx, seed);
  const byStep = new Map<number, NightAction[]>();
  for (const entry of log) byStep.set(entry.step, [...(byStep.get(entry.step) ?? []), entry.action]);
  while (!state.ended && state.step < MAX_NIGHT_STEPS) state = stepNight(ctx, state, byStep.get(state.step) ?? []);
  return state;
}

export interface NightOutcome {
  survived: boolean;
  cratesSaved: number;
  cratesTotal: number;
  storeHealth: number;
  storeHealthMax: number;
  zombiesKilled: number;
  zombiesTotal: number;
  trips: number;
  bittenCableIds: string[];
  events: NightEvent[];
}

export function nightOutcome(ctx: NightContext, state: NightState): NightOutcome {
  return {
    survived: state.ended === "dawn",
    cratesSaved: state.crates.length,
    cratesTotal: ctx.level.crates.length,
    storeHealth: state.storeHealth,
    storeHealthMax: ctx.night.storeHealth,
    zombiesKilled: state.killed,
    zombiesTotal: state.spawnPlan.length,
    trips: state.events.filter((event) => event.kind === "trip").length,
    bittenCableIds: [...new Set(state.damage.map((item) => item.cableId))],
    events: state.events,
  };
}
