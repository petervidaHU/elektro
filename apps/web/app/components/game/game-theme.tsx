import type { CSSProperties, ReactNode } from "react";
import { Box, DEFAULT_THEME, defaultCssVariablesResolver, mergeMantineTheme } from "@mantine/core";
import { theme } from "../../theme";

/**
 * The power-defence palette (docs/POWER_DEFENCE.md §7.4b, design boards in
 * docs/design/power-defence): each colour has one job. Only powered things
 * glow, red is for zombies only, a tripped breaker or a problem is amber.
 */
export const GAME = {
  night: "#0B0F17",
  ground: "#0F1622",
  panel: "#131B2A",
  surface: "#1B2333",
  surfaceHover: "#222C40",
  border: "#2A3447",
  line: "#22304A",
  grid: "#1E2B42",
  text: "#E8EEF7",
  dimmed: "#9AA6B8",
  muted: "#6B778A",
  /** Live current. */
  live: "#38E1F0",
  /** Lamp light, lit zones. */
  light: "#FFE9B0",
  /** Voltage drop, trips, design problems. */
  warning: "#FFB23E",
  /** Zombies only. */
  threat: "#FF4545",
  /** The player's selection and ghosts. */
  select: "#A99BFF",
  structure: "#7C879A",
  structureFill: "#3A4458",
  /** Crates of stock. */
  stock: "#C9A46A",
} as const;

/** Same colours as Pixi numbers. */
export const GAME_HEX = Object.fromEntries(
  Object.entries(GAME).map(([key, value]) => [key, Number.parseInt(value.slice(1), 16)]),
) as Record<keyof typeof GAME, number>;

/**
 * Mantine's dark colour scheme, scoped to the game screens (Q35, decided with
 * the user: dark game screens, the rest of the app stays light). Mantine's
 * component styles follow the nearest `data-mantine-color-scheme`, and the
 * scheme's CSS variables are set on the same element, tuned to the palette.
 */
const darkVariables = defaultCssVariablesResolver(mergeMantineTheme(DEFAULT_THEME, theme)).dark;
export const GAME_STYLE = {
  ...darkVariables,
  "--mantine-color-body": GAME.panel,
  "--mantine-color-text": GAME.text,
  "--mantine-color-dimmed": GAME.dimmed,
  "--mantine-color-default": GAME.surface,
  "--mantine-color-default-hover": GAME.surfaceHover,
  "--mantine-color-default-color": GAME.text,
  "--mantine-color-default-border": GAME.border,
  "--mantine-color-placeholder": GAME.muted,
  "--mantine-color-anchor": GAME.live,
  "--mantine-color-dark-4": GAME.line,
  "--mantine-color-dark-5": GAME.border,
  "--mantine-color-dark-6": GAME.ground,
  "--mantine-color-dark-7": GAME.panel,
  "--mantine-color-dark-8": GAME.night,
  colorScheme: "dark",
  color: GAME.text,
  background: GAME.panel,
} as CSSProperties;

export const GAME_SCHEME = { "data-mantine-color-scheme": "dark" } as const;

/** A game screen: the dark night panel inside the app shell. */
export function GameScreen(props: { children: ReactNode; testId?: string }) {
  return (
    <Box
      {...GAME_SCHEME}
      data-testid={props.testId}
      style={GAME_STYLE}
      p={{ base: "sm", sm: "lg" }}
      maw={960}
      bdrs="lg"
    >
      {props.children}
    </Box>
  );
}

/** Small caps label in the boards' monospace style ("ELIGAZÍTÁS", "A MAI KÉRDÉS"). */
export function Eyebrow(props: { children: ReactNode; color?: string }) {
  return (
    <Box
      component="span"
      style={{
        fontFamily: "var(--mantine-font-family-monospace)",
        fontSize: 12,
        letterSpacing: "0.14em",
        textTransform: "uppercase",
        color: props.color ?? GAME.dimmed,
      }}
    >
      {props.children}
    </Box>
  );
}
