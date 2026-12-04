import { useState, type CSSProperties } from "react";
import { Badge, Box, Button, Group, ScrollArea, SimpleGrid, Stack, Text, UnstyledButton } from "@mantine/core";
import { useTranslation } from "react-i18next";
import { formatQuantity, powerDefence, type Locale } from "@elektro/shared";
import { remainingInventory } from "../../lib/power-defence-build";
import { Eyebrow, GAME } from "./game-theme";

/** What a tap on the map does: the part picked in the library. */
export type Tool =
  | { kind: "load"; optionId: string }
  | { kind: "cable"; cableOptionId: string }
  | { kind: "breaker"; breakerOptionId: string }
  | { kind: "box" }
  | { kind: "connector"; connectorOptionId: string }
  | { kind: "erase" };

export const toolKey = (tool: Tool): string => {
  switch (tool.kind) {
    case "load":
      return `load-${tool.optionId}`;
    case "cable":
      return `cable-${tool.cableOptionId}`;
    case "breaker":
      return `breaker-${tool.breakerOptionId}`;
    case "connector":
      return `connector-${tool.connectorOptionId}`;
    default:
      return tool.kind;
  }
};

/** The catalogue part behind a tool (for its card and its category). */
export function toolPart(level: powerDefence.PlayableLevel, tool: Tool): string | null {
  switch (tool.kind) {
    case "load":
      return level.loadOptions.find((option) => option.id === tool.optionId)?.kind ?? null;
    case "cable":
      return "cable";
    case "breaker":
      return "mcb";
    case "box":
      return "junction-box";
    case "connector":
      return "connector";
    case "erase":
      return null;
  }
}

type Category = powerDefence.PartCategory;

interface Tile {
  key: string;
  partId: string;
  tool?: Tool;
  label: string;
  detail: string;
  state: "available" | "used-up" | "locked";
}

/** A small shape per part, in the map's language: circles defend, rectangles carry power. */
function PartIcon({ partId, muted }: { partId: string; muted: boolean }) {
  const colour = muted ? GAME.muted : undefined;
  const shape: Record<string, CSSProperties> = {
    lamp: { width: 16, height: 16, borderRadius: "50%", background: colour ?? GAME.light, boxShadow: muted ? undefined : `0 0 10px ${GAME.light}` },
    "heat-tower": { width: 18, height: 18, borderRadius: "50%", background: colour ?? GAME.live, outline: `2px solid ${colour ?? GAME.live}`, outlineOffset: 2 },
    mcb: { width: 12, height: 20, borderRadius: 2, border: `2px solid ${colour ?? GAME.live}` },
    cable: { width: 26, height: 4, borderRadius: 2, background: colour ?? GAME.live },
    "junction-box": { width: 18, height: 18, borderRadius: 3, border: `3px solid ${colour ?? GAME.structure}`, background: GAME.surface },
    connector: { width: 20, height: 10, borderRadius: 2, background: `repeating-linear-gradient(90deg, ${colour ?? GAME.text} 0 4px, transparent 4px 7px)` },
    erase: { width: 16, height: 16, border: `2px solid ${GAME.dimmed}`, borderRadius: 3, background: `linear-gradient(45deg, transparent 45%, ${GAME.dimmed} 45% 55%, transparent 55%)` },
  };
  return <Box aria-hidden="true" style={shape[partId] ?? { width: 16, height: 10, borderRadius: 2, background: GAME.structureFill }} />;
}

/**
 * The parts library (§7.4b): category chips, then the parts of one category
 * as tiles. A tile is available, selected, new, used up, or locked (showing
 * the level that unlocks it). Tap a tile, then tap the map; tap it again to
 * put the part down.
 */
export function PartsLibrary(props: {
  level: powerDefence.PlayableLevel;
  design: powerDefence.Design;
  locale: Locale;
  tool: Tool | null;
  onSelect: (tool: Tool | null) => void;
}) {
  const { t } = useTranslation();
  const { level, design, locale, tool } = props;
  const remaining = remainingInventory(level, design);
  const credits = (cost: number) => t("powerDefence.library.cost", { cost });
  const selected = tool ? toolKey(tool) : null;
  const newParts = new Set(level.newParts);

  const tiles: Record<Category, Tile[]> = {
    structures: [],
    sources: [],
    distribution: level.breakerOptions.map((option) => ({
      key: toolKey({ kind: "breaker", breakerOptionId: option.id }),
      partId: "mcb",
      tool: { kind: "breaker", breakerOptionId: option.id },
      label: t("powerDefence.library.breaker", { rating: formatQuantity(option.rating_A, "A", locale) }),
      detail: t("powerDefence.library.slots", { used: design.circuits.length, slots: level.board.slots }),
      state: design.circuits.length >= level.board.slots ? "used-up" : "available",
    })),
    wiring: [
      ...level.cableOptions.map(
        (option): Tile => ({
          key: toolKey({ kind: "cable", cableOptionId: option.id }),
          partId: "cable",
          tool: { kind: "cable", cableOptionId: option.id },
          label: t("powerDefence.library.cable", { size: formatQuantity(option.crossSection_mm2, "mm²", locale) }),
          detail: t("powerDefence.library.perCell", { cost: option.costPerCell }),
          state: "available",
        }),
      ),
      {
        key: "box",
        partId: "junction-box",
        tool: { kind: "box" },
        label: t("powerDefence.part.junction-box.name"),
        detail: credits(level.junctionBox.cost),
        state: "available",
      },
      ...level.connectorOptions.map(
        (option): Tile => ({
          key: toolKey({ kind: "connector", connectorOptionId: option.id }),
          partId: "connector",
          tool: { kind: "connector", connectorOptionId: option.id },
          label: t("powerDefence.library.connector", { ports: option.ports }),
          detail: t("powerDefence.library.connectorCost", { cost: option.cost }),
          state: "available",
        }),
      ),
    ],
    lighting: [],
    turrets: [],
    measuring: [],
  };
  for (const entry of level.inventory) {
    const option = level.loadOptions.find((item) => item.id === entry.optionId);
    if (!option) continue;
    const left = remaining.find((item) => item.optionId === entry.optionId)?.left ?? 0;
    const category = powerDefence.catalogPart(option.kind)?.category ?? "lighting";
    tiles[category].push({
      key: toolKey({ kind: "load", optionId: option.id }),
      partId: option.kind,
      tool: { kind: "load", optionId: option.id },
      label: `${t(`powerDefence.part.${option.kind}.name`)} ${formatQuantity(option.power_W, "W", locale)}`,
      detail: left === 0 ? t("powerDefence.library.usedUp") : t("powerDefence.library.left", { count: left }),
      state: left === 0 ? "used-up" : "available",
    });
  }
  // A look ahead: what the next level brings, locked.
  for (const part of powerDefence.nextLevelParts(level.tier)) {
    tiles[part.category].push({
      key: `locked-${part.id}`,
      partId: part.id,
      label: t(`powerDefence.part.${part.id}.name`),
      detail: t("powerDefence.library.lockedAt", { tier: part.unlockTier }),
      state: "locked",
    });
  }

  const categories = powerDefence.PART_CATEGORIES.flatMap((category) => {
    if (tiles[category].length > 0) {
      // New parts, not tiles: two breaker ratings are one new part.
      const fresh = new Set(
        tiles[category].filter((tile) => tile.state !== "locked" && newParts.has(tile.partId)).map((tile) => tile.partId),
      ).size;
      const open = tiles[category].some((tile) => tile.state !== "locked");
      return [{ category, fresh, lockedAt: open ? null : level.tier + 1 }];
    }
    // A category with nothing yet: a disabled chip says when it opens.
    const future = powerDefence.PART_CATALOGUE.filter((part) => part.category === category && part.unlockTier > level.tier);
    return future.length > 0 ? [{ category, fresh: 0, lockedAt: Math.min(...future.map((part) => part.unlockTier)) }] : [];
  });
  const firstOpen = categories.find((entry) => tiles[entry.category].some((tile) => tile.state !== "locked"))?.category;
  const [chosen, setChosen] = useState<Category | null>(null);
  const toolCategory = tool ? powerDefence.catalogPart(toolPart(level, tool) ?? "")?.category : undefined;
  const active = chosen ?? toolCategory ?? firstOpen ?? "lighting";

  const tile = (entry: Tile) => {
    const isSelected = entry.key === selected;
    const isNew = entry.state !== "locked" && newParts.has(entry.partId);
    const disabled = entry.state === "locked" || (entry.state === "used-up" && !isSelected);
    return (
      <UnstyledButton
        key={entry.key}
        data-testid={entry.state === "locked" ? `pd-locked-${entry.partId}` : `pd-part-${entry.key}`}
        aria-pressed={entry.tool ? isSelected : undefined}
        disabled={disabled}
        onClick={() => entry.tool && props.onSelect(isSelected ? null : entry.tool)}
        style={{
          position: "relative",
          minHeight: 84,
          borderRadius: 10,
          padding: "10px 6px 8px",
          background: entry.state === "locked" ? GAME.night : GAME.surface,
          border: isSelected ? `2px solid ${GAME.select}` : `1px ${entry.state === "locked" ? "dashed" : "solid"} ${GAME.border}`,
          color: disabled ? GAME.muted : GAME.text,
          opacity: entry.state === "used-up" && !isSelected ? 0.6 : 1,
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          justifyContent: "center",
          gap: 6,
          textAlign: "center",
        }}
      >
        {isNew && (
          <Badge size="xs" radius="sm" color={GAME.live} autoContrast style={{ position: "absolute", top: 4, right: 4 }}>
            {t("powerDefence.library.new")}
          </Badge>
        )}
        <Box h={22} style={{ display: "flex", alignItems: "center" }}>
          <PartIcon partId={entry.partId} muted={disabled} />
        </Box>
        <Text size="xs" fw={600} lh={1.2}>
          {entry.label}
        </Text>
        <Text size="xs" lh={1.2} c={isSelected ? GAME.select : GAME.dimmed} ff="monospace">
          {isSelected ? t("powerDefence.library.selected") : entry.detail}
        </Text>
      </UnstyledButton>
    );
  };

  return (
    <Stack gap="xs" data-testid="pd-library">
      <Group justify="space-between" align="baseline">
        <Eyebrow>{t("powerDefence.library.title")}</Eyebrow>
      </Group>
      <ScrollArea type="auto" scrollbarSize={6} offsetScrollbars="x">
        <Group wrap="nowrap" gap={6}>
          {categories.map(({ category, fresh, lockedAt }) => {
            const name = t(`powerDefence.library.category.${category}`);
            const isActive = category === active;
            const label =
              lockedAt !== null
                ? t("powerDefence.library.categoryLocked", { name, tier: lockedAt })
                : fresh > 0
                  ? t("powerDefence.library.categoryNew", { name, count: fresh })
                  : name;
            return (
              <Button
                key={category}
                data-testid={`pd-cat-${category}`}
                aria-pressed={isActive}
                radius="xl"
                size="sm"
                h={44}
                variant={isActive ? "filled" : "default"}
                color={isActive ? GAME.light : undefined}
                autoContrast
                disabled={lockedAt !== null && tiles[category].length === 0}
                onClick={() => setChosen(category)}
                style={{ flexShrink: 0 }}
              >
                {label}
              </Button>
            );
          })}
        </Group>
      </ScrollArea>
      <SimpleGrid cols={{ base: 4, xs: 5, sm: 6 }} spacing={8} verticalSpacing={8}>
        {tiles[active].map(tile)}
        {tile({
          key: "erase",
          partId: "erase",
          tool: { kind: "erase" },
          label: t("powerDefence.library.erase"),
          detail: t("powerDefence.library.eraseDetail"),
          state: "available",
        })}
      </SimpleGrid>
    </Stack>
  );
}
