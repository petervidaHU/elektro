import { fileURLToPath } from "node:url";

/** `apps/api/content/lessons` - the same relative path from src/ and dist/. */
export const LESSONS_ROOT = fileURLToPath(new URL("../../content/lessons", import.meta.url));

/** `apps/api/content/games/power-defence/levels` (docs/POWER_DEFENCE.md §7.2). */
export const POWER_DEFENCE_LEVELS_ROOT = fileURLToPath(
  new URL("../../content/games/power-defence/levels", import.meta.url),
);
