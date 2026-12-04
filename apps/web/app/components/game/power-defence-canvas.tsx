import { useEffect, useRef, useState } from "react";
import type { Application, Graphics } from "pixi.js";
import type { powerDefence } from "@elektro/shared";

type Cell = powerDefence.Cell;

/** At least the app's touch target (docs/POWER_DEFENCE.md §7.2: ≥ 44 px cells). */
const MIN_CELL_PX = 44;
const MAX_CELL_PX = 64;

/** One colour per circuit, in order; game-only, never an electrical meaning. */
const CIRCUIT_COLOURS = [0x1c7ed6, 0xe8590c, 0x2f9e44, 0x9c36b5, 0x0c8599, 0xf08c00, 0xc2255c, 0x5c940d];

export interface CanvasLoad {
  id: string;
  kind: powerDefence.LoadKind;
  cell: Cell;
  /** 0..1: delivered power share (0 = dark). */
  glow: number;
  /** Over the job's permitted drop. */
  warning: boolean;
}

export interface CanvasBox {
  id: string;
  cell: Cell;
  /** Connectors chosen and enough ports. */
  ok: boolean;
}

export interface CanvasZone {
  id: string;
  kind: powerDefence.ZoneKind;
  from: Cell;
  to: Cell;
  covered: boolean;
}

export interface CanvasCable {
  id: string;
  route: Cell[];
  circuitIndex: number;
  crossSection_mm2: number;
}

export interface PowerDefenceCanvasProps {
  grid: { width: number; height: number };
  board: { cell: Cell; slots: number; used: number };
  zones: CanvasZone[];
  loads: CanvasLoad[];
  boxes: CanvasBox[];
  cables: CanvasCable[];
  /** Cells a cable may start from (shown while the cable tool is picked and no start is chosen). */
  starts: Cell[];
  selectedStart: Cell | null;
  pendingRoute: Cell[] | null;
  onCellTap: (cell: Cell) => void;
  /** Accessible name of the canvas. */
  label: string;
}

/**
 * The power-defence board, drawn with PixiJS (Q29). Rendering stays dumb: it
 * draws the props and turns taps into cells; all state lives in the route.
 * Pixi is imported dynamically inside the effect, so SSR and every other route
 * stay Pixi-free.
 */
export function PowerDefenceCanvas(props: PowerDefenceCanvasProps) {
  const host = useRef<HTMLDivElement>(null);
  const app = useRef<Application | null>(null);
  const layer = useRef<Graphics | null>(null);
  const latest = useRef(props);
  // The Pixi tap handler and the resize observer read the newest props.
  useEffect(() => {
    latest.current = props;
  });
  const [cellPx, setCellPx] = useState(MIN_CELL_PX);
  const [ready, setReady] = useState(false);

  // Cell size follows the available width, never below the touch target.
  useEffect(() => {
    const element = host.current;
    if (!element) return;
    const measure = () => {
      const fit = Math.floor(element.clientWidth / latest.current.grid.width);
      setCellPx(Math.max(MIN_CELL_PX, Math.min(MAX_CELL_PX, fit)));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    let cancelled = false;
    let created: Application | null = null;
    void (async () => {
      const pixi = await import("pixi.js");
      const instance = new pixi.Application();
      await instance.init({
        width: 1,
        height: 1,
        background: 0xf8f9fa,
        antialias: true,
        resolution: window.devicePixelRatio || 1,
        autoDensity: true,
        // The board is static between taps: no 60 fps ticker, one render per change.
        autoStart: false,
      });
      created = instance;
      if (cancelled) {
        instance.destroy(true, { children: true });
        return;
      }
      const graphics = new pixi.Graphics();
      instance.stage.addChild(graphics);
      instance.stage.eventMode = "static";
      instance.stage.hitArea = instance.screen;
      instance.stage.on("pointertap", (event) => {
        const size = Number(instance.canvas.dataset.cellSize);
        const x = Math.floor(event.global.x / size);
        const y = Math.floor(event.global.y / size);
        const { grid, onCellTap } = latest.current;
        if (x >= 0 && y >= 0 && x < grid.width && y < grid.height) onCellTap([x, y]);
      });
      instance.canvas.setAttribute("role", "img");
      instance.canvas.dataset.testid = "pd-canvas";
      instance.canvas.style.touchAction = "manipulation";
      host.current?.appendChild(instance.canvas);
      app.current = instance;
      layer.current = graphics;
      setReady(true);
    })();
    return () => {
      cancelled = true;
      if (created) created.destroy(true, { children: true });
      app.current = null;
      layer.current = null;
    };
  }, []);

  useEffect(() => {
    const instance = app.current;
    const g = layer.current;
    if (!ready || !instance || !g) return;
    const { grid, board, zones, loads, boxes, cables, starts, selectedStart, pendingRoute, label } = props;
    const size = cellPx;
    instance.renderer.resize(grid.width * size, grid.height * size);
    instance.stage.hitArea = instance.screen;
    instance.canvas.dataset.cellSize = String(size);
    instance.canvas.setAttribute("aria-label", label);

    const centre = (cell: Cell) => [cell[0] * size + size / 2, cell[1] * size + size / 2] as const;
    g.clear();

    for (let x = 0; x < grid.width; x++) {
      for (let y = 0; y < grid.height; y++) {
        g.rect(x * size + 1, y * size + 1, size - 2, size - 2).fill(0xffffff).stroke({ width: 1, color: 0xdee2e6 });
      }
    }

    for (const zone of zones) {
      const [x0, y0] = [zone.from[0] * size, zone.from[1] * size];
      const width = (zone.to[0] - zone.from[0] + 1) * size;
      const height = (zone.to[1] - zone.from[1] + 1) * size;
      const colour = zone.kind === "light" ? 0xffd43b : 0xfa5252;
      g.rect(x0 + 2, y0 + 2, width - 4, height - 4)
        .fill({ color: colour, alpha: 0.14 })
        .stroke({ width: 2, color: zone.covered ? 0x40c057 : colour, alpha: 0.8 });
    }

    for (const cable of cables) {
      const points = cable.route.flatMap((cell) => centre(cell));
      const colour = CIRCUIT_COLOURS[cable.circuitIndex % CIRCUIT_COLOURS.length] ?? 0x495057;
      g.poly(points, false).stroke({ width: 2 + cable.crossSection_mm2 * 1.6, color: colour, cap: "round", join: "round" });
    }

    if (pendingRoute) {
      g.poly(pendingRoute.flatMap((cell) => centre(cell)), false).stroke({ width: 4, color: 0x868e96, alpha: 0.6, cap: "round" });
    }

    const [bx, by] = [board.cell[0] * size, board.cell[1] * size];
    g.rect(bx + size * 0.15, by + size * 0.15, size * 0.7, size * 0.7).fill(0x343a40);
    // One mark per breaker slot: lit when a breaker sits in it.
    const slotWidth = (size * 0.56) / board.slots;
    for (let slot = 0; slot < board.slots; slot++) {
      g.rect(bx + size * 0.22 + slot * slotWidth, by + size * 0.3, slotWidth * 0.8, size * 0.16).fill(
        slot < board.used ? 0xffd43b : 0x5c5f66,
      );
    }

    for (const box of boxes) {
      const [cx, cy] = centre(box.cell);
      g.rect(cx - size * 0.2, cy - size * 0.2, size * 0.4, size * 0.4)
        .fill(0xe9ecef)
        .stroke({ width: 3, color: box.ok ? 0x495057 : 0xf08c00 });
      g.circle(cx, cy, size * 0.06).fill(0x495057);
    }

    for (const load of loads) {
      const [cx, cy] = centre(load.cell);
      if (load.kind === "lamp") {
        if (load.glow > 0) g.circle(cx, cy, size * (0.3 + 0.35 * load.glow)).fill({ color: 0xffe066, alpha: 0.45 });
        g.circle(cx, cy, size * 0.22).fill(load.glow > 0 ? 0xfab005 : 0xadb5bd);
      } else {
        const r = size * 0.3;
        g.poly([cx, cy - r, cx + r, cy + r * 0.8, cx - r, cy + r * 0.8]).fill(load.glow > 0 ? 0xc92a2a : 0xadb5bd);
      }
      if (load.warning) g.circle(cx, cy, size * 0.42).stroke({ width: 3, color: 0xf03e3e });
    }

    if (selectedStart) {
      const [cx, cy] = centre(selectedStart);
      g.circle(cx, cy, size * 0.45).stroke({ width: 4, color: 0x1c7ed6 });
    } else {
      for (const start of starts) {
        const [cx, cy] = centre(start);
        g.circle(cx, cy, size * 0.1).fill({ color: 0x1c7ed6, alpha: 0.8 });
      }
    }
    instance.render();
  }, [ready, cellPx, props]);

  return <div ref={host} style={{ width: "100%", overflowX: "auto", lineHeight: 0 }} />;
}
