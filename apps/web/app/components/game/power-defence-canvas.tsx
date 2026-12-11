import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { ActionIcon, Group } from "@mantine/core";
import { useTranslation } from "react-i18next";
import type { Application, Graphics } from "pixi.js";
import type { powerDefence } from "@elektro/shared";
import { GAME, GAME_HEX } from "./game-theme";

type Cell = powerDefence.Cell;

/**
 * Zoom (docs/POWER_DEFENCE.md §7.2, Q49): the map has 1 m cells, so the whole
 * yard does not fit a phone at a tappable size. The cell size runs from "the
 * yard fits the width" up to the app's touch target; the player zooms with
 * the buttons and pans by swiping the map. The interactive map opens at a
 * working size, the briefing preview shows the whole yard.
 */
const MAX_CELL_PX = 44;
const WORKING_CELL_PX = 28;
const MIN_FIT_PX = 6;
const ZOOM_FACTOR = 1.3;
/** The canvas bitmap is kept small: 36 cells at 44 px and a density of 3 would be 40 million pixels. */
const MAX_DENSITY = 2;

export interface CanvasLoad {
  id: string;
  kind: powerDefence.LoadKind;
  cell: Cell;
  /** 0..1: delivered power share (0 = dark). */
  glow: number;
  /** A stronger model of its kind: drawn bigger. */
  strong?: boolean;
  /** Over the job's permitted drop. */
  warning: boolean;
  /** Night: the lamp's lit radius in cells, from the simulation (replaces the day's sketch). */
  radius_cells?: number;
  /** Night: switched off by the player. */
  off?: boolean;
}

/** The night layer (PD4): what the simulation returns, drawn on top of the yard. */
export interface CanvasNight {
  /** Positions in cell units (the centre of cell (i, j) is (i + 0.5, j + 0.5)). */
  zombies: { id: number; kind: powerDefence.ZombieKind; x: number; y: number; lit: boolean }[];
  /** Heat beams: from a turret's cell to the zombie it burns. */
  beams: { from: Cell; x: number; y: number }[];
  /** Cells where a cable was bitten through. */
  damage: Cell[];
}

export interface CanvasBox {
  id: string;
  cell: Cell;
  /** Connectors chosen and enough ports. */
  ok: boolean;
  live: boolean;
}

export interface CanvasCable {
  id: string;
  route: Cell[];
  crossSection_mm2: number;
  /** On a circuit that reaches the board: current flows. */
  live: boolean;
  /** Bitten last night and not relaid yet (campaign, §7.4c): drawn in amber. */
  damaged?: boolean;
}

export interface PowerDefenceCanvasProps {
  grid: { width: number; height: number };
  board: { cell: Cell; slots: number; used: number };
  structures: powerDefence.Structure[];
  crates: Cell[];
  loads: CanvasLoad[];
  boxes: CanvasBox[];
  cables: CanvasCable[];
  /** Cells a cable may start from (shown while the cable tool is picked and no start is chosen). */
  starts: Cell[];
  selectedStart: Cell | null;
  pendingRoute: Cell[] | null;
  /** Without it the map is a preview (the briefing): nothing reacts to taps. */
  onCellTap?: (cell: Cell) => void;
  /** Accessible name of the canvas. */
  label: string;
  /** Map labels drawn over the canvas (structures). */
  labels: { store: string };
  testId?: string;
  night?: CanvasNight;
}

/**
 * The power-defence map, drawn with PixiJS (Q29) in the night palette
 * (§7.4b): squares attack, circles defend, rectangles carry power; structures
 * are grey, crates tan, and only powered things glow (additive blending).
 * Rendering stays dumb: it draws the props and turns taps into cells; all
 * state lives in the route. Pixi is imported dynamically inside the effect,
 * so SSR and every other route stay Pixi-free. The map renders on change
 * only: in the day on every edit, at night on every simulation step.
 */
export function PowerDefenceCanvas(props: PowerDefenceCanvasProps) {
  const outer = useRef<HTMLDivElement>(null);
  const host = useRef<HTMLDivElement>(null);
  const app = useRef<Application | null>(null);
  const layers = useRef<{ base: Graphics; glow: Graphics; top: Graphics } | null>(null);
  const latest = useRef(props);
  // The Pixi tap handler and the resize observer read the newest props.
  useEffect(() => {
    latest.current = props;
  });
  const scroller = useRef<HTMLDivElement>(null);
  const interactive = props.onCellTap !== undefined;
  const { t } = useTranslation();
  const [ready, setReady] = useState(false);
  // The width of the map's column decides what "the whole yard" means.
  const [width, setWidth] = useState(0);
  const [zoomed, setZoomed] = useState<number | null>(null);
  const fitPx = Math.max(MIN_FIT_PX, Math.min(MAX_CELL_PX, Math.floor(width / props.grid.width)));
  const cellPx = interactive ? Math.max(fitPx, Math.min(MAX_CELL_PX, zoomed ?? WORKING_CELL_PX)) : fitPx;
  // What to keep in the middle of the view when the zoom changes, in cell units.
  const anchor = useRef<{ x: number; y: number } | null>(null);

  useEffect(() => {
    const element = outer.current;
    if (!element) return;
    const measure = () => setWidth(element.clientWidth);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const zoomTo = (target: number) => {
    const view = scroller.current;
    if (view) {
      anchor.current = {
        x: (view.scrollLeft + view.clientWidth / 2) / cellPx,
        y: (view.scrollTop + view.clientHeight / 2) / cellPx,
      };
    }
    setZoomed(Math.max(fitPx, Math.min(MAX_CELL_PX, Math.round(target))));
  };

  // After a zoom: the middle of the view stays where it was.
  useLayoutEffect(() => {
    const view = scroller.current;
    const at = anchor.current;
    if (!view || !at) return;
    anchor.current = null;
    view.scrollLeft = at.x * cellPx - view.clientWidth / 2;
    view.scrollTop = at.y * cellPx - view.clientHeight / 2;
  }, [cellPx]);

  // The first view of an interactive map is on the board.
  const opened = useRef(false);
  useEffect(() => {
    const view = scroller.current;
    if (!ready || !view || !interactive || opened.current || width === 0) return;
    opened.current = true;
    const [bx, by] = latest.current.board.cell;
    view.scrollLeft = (bx + 0.5) * cellPx - view.clientWidth / 2;
    view.scrollTop = (by + 0.5) * cellPx - view.clientHeight / 2;
  }, [ready, interactive, width, cellPx]);

  useEffect(() => {
    let cancelled = false;
    let created: Application | null = null;
    void (async () => {
      const pixi = await import("pixi.js");
      const instance = new pixi.Application();
      await instance.init({
        width: 1,
        height: 1,
        background: GAME_HEX.ground,
        antialias: true,
        // The 2D canvas renderer, not WebGL: the WebGL map was left unpainted
        // after scrolling, with stale copies of the page showing in its place.
        preference: "canvas",
        resolution: Math.min(window.devicePixelRatio || 1, MAX_DENSITY),
        autoDensity: true,
        // The board is static between taps: no 60 fps ticker, one render per change.
        autoStart: false,
      });
      created = instance;
      if (cancelled) {
        instance.destroy(true, { children: true });
        return;
      }
      const base = new pixi.Graphics();
      const glow = new pixi.Graphics();
      glow.blendMode = "add";
      const top = new pixi.Graphics();
      instance.stage.addChild(base, glow, top);
      // Taps are read from the canvas's own click, not Pixi's pointertap: a
      // modal opened on pointer-up would otherwise receive the browser's
      // following click (a "ghost click") on whatever sits under the finger.
      instance.canvas.addEventListener("click", (event) => {
        const { grid, onCellTap } = latest.current;
        if (!onCellTap) return;
        const size = Number(instance.canvas.dataset.cellSize);
        const rect = instance.canvas.getBoundingClientRect();
        const x = Math.floor((event.clientX - rect.left) / size);
        const y = Math.floor((event.clientY - rect.top) / size);
        if (x >= 0 && y >= 0 && x < grid.width && y < grid.height) onCellTap([x, y]);
      });
      instance.canvas.setAttribute("role", "img");
      instance.canvas.dataset.testid = latest.current.testId ?? "pd-canvas";
      instance.canvas.style.touchAction = "manipulation";
      instance.canvas.style.display = "block";
      instance.canvas.style.borderRadius = "12px";
      host.current?.prepend(instance.canvas);
      app.current = instance;
      layers.current = { base, glow, top };
      setReady(true);
    })();
    return () => {
      cancelled = true;
      if (created) created.destroy(true, { children: true });
      app.current = null;
      layers.current = null;
    };
  }, []);

  useEffect(() => {
    const instance = app.current;
    if (!ready || !instance || !layers.current) return;
    const { base: g, glow, top } = layers.current;
    const { grid, board, structures, crates, loads, boxes, cables, starts, selectedStart, pendingRoute, label, night } =
      props;
    const size = cellPx;
    instance.renderer.resize(grid.width * size, grid.height * size);
    instance.canvas.dataset.cellSize = String(size);
    instance.canvas.setAttribute("aria-label", label);

    const centre = (cell: Cell) => [cell[0] * size + size / 2, cell[1] * size + size / 2] as const;
    const area = (from: Cell, to: Cell) =>
      [from[0] * size, from[1] * size, (to[0] - from[0] + 1) * size, (to[1] - from[1] + 1) * size] as const;

    g.clear();
    glow.clear();
    top.clear();

    for (let x = 0; x <= grid.width; x++) g.moveTo(x * size, 0).lineTo(x * size, grid.height * size);
    for (let y = 0; y <= grid.height; y++) g.moveTo(0, y * size).lineTo(grid.width * size, y * size);
    g.stroke({ width: 1, color: GAME_HEX.grid });

    for (const structure of structures) {
      const [x, y, w, h] = area(structure.from, structure.to);
      g.rect(x + 2, y + 2, w - 4, h - 4).fill(GAME_HEX.panel).stroke({ width: 2, color: GAME_HEX.text });
    }

    // Crates: rounded and taped, so they never read as zombie squares.
    for (const crate of crates) {
      const [cx, cy] = centre(crate);
      const s = size * 0.56;
      g.roundRect(cx - s / 2, cy - s / 2, s, s, size * 0.1).fill(GAME_HEX.stock);
      g.rect(cx - s / 2, cy - size * 0.04, s, size * 0.08).fill({ color: GAME_HEX.night, alpha: 0.25 });
    }

    for (const cable of cables) {
      const points = cable.route.flatMap((cell) => centre(cell));
      const width = 2 + cable.crossSection_mm2 * 1.4;
      if (cable.damaged) {
        g.poly(points, false).stroke({ width, color: GAME_HEX.warning, cap: "round", join: "round" });
      } else if (cable.live) {
        glow.poly(points, false).stroke({ width: width + 8, color: GAME_HEX.live, alpha: 0.18, cap: "round", join: "round" });
        g.poly(points, false).stroke({ width, color: GAME_HEX.live, cap: "round", join: "round" });
      } else {
        g.poly(points, false).stroke({ width, color: GAME_HEX.border, cap: "round", join: "round" });
      }
    }

    if (pendingRoute) {
      top.poly(pendingRoute.flatMap((cell) => centre(cell)), false).stroke({
        width: 4,
        color: GAME_HEX.select,
        alpha: 0.8,
        cap: "round",
        join: "round",
      });
    }

    // The board: a rectangle carries power; a bar per breaker, lit, and one dark free slot.
    const [bx, by] = [board.cell[0] * size, board.cell[1] * size];
    const boardLive = board.used > 0;
    g.roundRect(bx + size * 0.14, by + size * 0.2, size * 0.72, size * 0.6, 4)
      .fill(GAME_HEX.night)
      .stroke({ width: 2, color: boardLive ? GAME_HEX.live : GAME_HEX.structure });
    if (boardLive) {
      glow.roundRect(bx + size * 0.1, by + size * 0.16, size * 0.8, size * 0.68, 6).fill({ color: GAME_HEX.live, alpha: 0.12 });
    }
    // The used slots and a free one: a bar for every slot would not be readable.
    const bars = Math.min(board.slots, Math.max(2, board.used + 1));
    const slotWidth = (size * 0.56) / bars;
    for (let slot = 0; slot < bars; slot++) {
      g.rect(bx + size * 0.22 + slot * slotWidth, by + size * 0.3, slotWidth * 0.7, size * 0.4).fill(
        slot < board.used ? GAME_HEX.live : GAME_HEX.border,
      );
    }

    for (const box of boxes) {
      const [cx, cy] = centre(box.cell);
      const stroke = !box.ok ? GAME_HEX.warning : box.live ? GAME_HEX.live : GAME_HEX.structure;
      g.roundRect(cx - size * 0.2, cy - size * 0.2, size * 0.4, size * 0.4, 3)
        .fill(GAME_HEX.surface)
        .stroke({ width: 3, color: stroke });
      g.circle(cx, cy, size * 0.06).fill(stroke);
    }

    for (const load of loads) {
      const [cx, cy] = centre(load.cell);
      const powered = load.glow > 0;
      if (load.kind === "lamp") {
        if (powered) {
          // The lit pool follows delivered power (§3): voltage drop shrinks it.
          const radius = load.radius_cells !== undefined ? size * load.radius_cells : size * (0.6 + 1.1 * load.glow);
          for (let ring = 4; ring >= 1; ring--) {
            glow.circle(cx, cy, (radius * ring) / 4).fill({ color: GAME_HEX.light, alpha: 0.06 });
          }
          // At night the edge of the light matters: turrets only see inside it.
          if (load.radius_cells !== undefined) glow.circle(cx, cy, radius).stroke({ width: 1, color: GAME_HEX.light, alpha: 0.35 });
          g.circle(cx, cy, size * 0.18).fill(GAME_HEX.light);
        } else {
          g.circle(cx, cy, size * 0.18).fill(GAME_HEX.night).stroke({ width: 2, color: GAME_HEX.muted });
        }
      } else if (powered) {
        // A turret: a circle (defenders are circles), with a ring when powered.
        // The stronger model is bigger and has a second ring.
        const r = load.strong ? 1.2 : 1;
        glow.circle(cx, cy, size * 0.42 * r).fill({ color: GAME_HEX.live, alpha: 0.16 });
        g.circle(cx, cy, size * 0.26 * r).fill(GAME_HEX.live);
        g.circle(cx, cy, size * 0.36 * r).stroke({ width: 2, color: GAME_HEX.live, alpha: 0.7 });
        if (load.strong) g.circle(cx, cy, size * 0.5).stroke({ width: 2, color: GAME_HEX.live, alpha: 0.5 });
        g.circle(cx, cy, size * 0.08).fill(GAME_HEX.night);
      } else {
        if (load.strong) g.circle(cx, cy, size * 0.4).stroke({ width: 2, color: GAME_HEX.muted });
        g.circle(cx, cy, size * 0.26).fill(GAME_HEX.night).stroke({ width: 3, color: GAME_HEX.muted });
        g.circle(cx, cy, size * 0.08).fill(GAME_HEX.muted);
      }
      if (load.warning) top.circle(cx, cy, size * 0.44).stroke({ width: 3, color: GAME_HEX.warning });
      // Switched off by hand: a slash over the part.
      if (load.off) top.moveTo(cx - size * 0.3, cy + size * 0.3).lineTo(cx + size * 0.3, cy - size * 0.3).stroke({ width: 3, color: GAME_HEX.dimmed });
    }

    if (night) {
      // A bitten cable: an amber spark where the insulation is gone.
      for (const cell of night.damage) {
        const [cx, cy] = centre(cell);
        const r = size * 0.22;
        top.moveTo(cx - r, cy - r).lineTo(cx + r, cy + r).moveTo(cx + r, cy - r).lineTo(cx - r, cy + r).stroke({ width: 4, color: GAME_HEX.warning });
      }
      for (const beam of night.beams) {
        const [fx, fy] = centre(beam.from);
        glow.moveTo(fx, fy).lineTo(beam.x * size, beam.y * size).stroke({ width: 6, color: GAME_HEX.live, alpha: 0.35 });
        top.moveTo(fx, fy).lineTo(beam.x * size, beam.y * size).stroke({ width: 2, color: GAME_HEX.live });
      }
      // Zombies are red squares (only zombies are red). In the dark only a faint outline: the player sees them, the turrets do not.
      for (const zombie of night.zombies) {
        const s = size * (zombie.kind === "cable-biter" ? 0.36 : 0.46);
        const [zx, zy] = [zombie.x * size - s / 2, zombie.y * size - s / 2];
        if (zombie.lit) {
          top.rect(zx, zy, s, s).fill(GAME_HEX.threat);
          if (zombie.kind === "cable-biter") top.rect(zx + s * 0.3, zy + s * 0.3, s * 0.4, s * 0.4).fill(GAME_HEX.night);
        } else {
          top.rect(zx, zy, s, s).stroke({ width: 2, color: GAME_HEX.threat, alpha: 0.45 });
        }
      }
    }

    if (selectedStart) {
      const [cx, cy] = centre(selectedStart);
      top.circle(cx, cy, size * 0.45).stroke({ width: 4, color: GAME_HEX.select });
    } else {
      for (const start of starts) {
        const [cx, cy] = centre(start);
        top.circle(cx, cy, size * 0.12).fill({ color: GAME_HEX.select, alpha: 0.9 });
      }
    }
    instance.render();
  }, [ready, cellPx, props]);

  const { grid, structures, labels } = props;
  const store = structures.find((structure) => structure.kind === "store");
  const tag = (key: string, cell: Cell, text: string, color: string) => (
    <span
      key={key}
      aria-hidden="true"
      style={{
        position: "absolute",
        left: cell[0] * cellPx + 7,
        top: cell[1] * cellPx + 6,
        fontFamily: "var(--mantine-font-family-monospace)",
        fontSize: 10,
        letterSpacing: "0.08em",
        fontWeight: 600,
        color,
        pointerEvents: "none",
        lineHeight: 1,
      }}
    >
      {text}
    </span>
  );

  return (
    <div ref={outer} style={{ width: "100%" }}>
      {interactive && (
        <Group gap="xs" justify="flex-end" mb="xs">
          <ActionIcon
            variant="default"
            size={44}
            aria-label={t("powerDefence.map.zoomOut")}
            data-testid="pd-zoom-out"
            disabled={cellPx <= fitPx}
            onClick={() => zoomTo(cellPx / ZOOM_FACTOR)}
          >
            −
          </ActionIcon>
          <ActionIcon
            variant="default"
            size={44}
            aria-label={t("powerDefence.map.zoomIn")}
            data-testid="pd-zoom-in"
            disabled={cellPx >= MAX_CELL_PX}
            onClick={() => zoomTo(cellPx * ZOOM_FACTOR)}
          >
            +
          </ActionIcon>
          <ActionIcon
            variant="default"
            size={44}
            aria-label={t("powerDefence.map.zoomFit")}
            data-testid="pd-zoom-fit"
            disabled={cellPx <= fitPx}
            onClick={() => zoomTo(fitPx)}
          >
            ⤢
          </ActionIcon>
        </Group>
      )}
      {/* The map pans by swiping this box (native scrolling, no custom gesture). */}
      <div
        ref={scroller}
        style={{ overflow: interactive ? "auto" : "hidden", maxHeight: interactive ? "70vh" : undefined, borderRadius: 12 }}
      >
        <div ref={host} style={{ position: "relative", width: grid.width * cellPx, lineHeight: 0 }}>
          {ready && store && tag("store", store.from, labels.store, GAME.text)}
        </div>
      </div>
    </div>
  );
}
