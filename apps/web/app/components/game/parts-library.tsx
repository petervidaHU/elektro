import { Button, Group, ScrollArea, Stack, Text } from "@mantine/core";
import { useTranslation } from "react-i18next";
import { formatQuantity, type Locale, type powerDefence } from "@elektro/shared";
import { remainingInventory } from "../../lib/power-defence-build";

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

const ICON: Record<powerDefence.LoadKind, string> = { lamp: "💡", turret: "🗼" };

interface Part {
  tool: Tool;
  icon: string;
  label: string;
  detail: string;
  disabled?: boolean;
}

/**
 * The parts library (§7.4a): every part the level offers, grouped like an
 * electrician's van, in one strip that scrolls sideways right above the map,
 * so picking a part and tapping the map need no page scrolling. Tap a part,
 * then tap the map; tap it again to put it down.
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

  const groups: { key: string; parts: Part[] }[] = [
    {
      key: "loads",
      parts: level.inventory.flatMap((entry) => {
        const option = level.loadOptions.find((item) => item.id === entry.optionId);
        if (!option) return [];
        const left = remaining.find((item) => item.optionId === entry.optionId)?.left ?? 0;
        return [
          {
            tool: { kind: "load", optionId: option.id },
            icon: ICON[option.kind],
            label: `${t(`powerDefence.library.load.${option.kind}`)} ${formatQuantity(option.power_W, "W", locale)}`,
            detail: t("powerDefence.library.left", { count: left }),
            disabled: left === 0,
          },
        ];
      }),
    },
    {
      key: "cables",
      parts: level.cableOptions.map((option) => ({
        tool: { kind: "cable", cableOptionId: option.id },
        icon: "〰️",
        label: t("powerDefence.library.cable", { size: formatQuantity(option.crossSection_mm2, "mm²", locale) }),
        detail: t("powerDefence.library.perCell", { cost: option.costPerCell }),
      })),
    },
    {
      key: "board",
      parts: level.breakerOptions.map((option) => ({
        tool: { kind: "breaker", breakerOptionId: option.id },
        icon: "🔌",
        label: t("powerDefence.library.breaker", { rating: formatQuantity(option.rating_A, "A", locale) }),
        detail: `${credits(option.cost)} · ${t("powerDefence.library.slots", { used: design.circuits.length, slots: level.board.slots })}`,
        disabled: design.circuits.length >= level.board.slots,
      })),
    },
    {
      key: "fittings",
      parts: [
        {
          tool: { kind: "box" },
          icon: "🔲",
          label: t("powerDefence.library.box"),
          detail: credits(level.junctionBox.cost),
        },
        ...level.connectorOptions.map(
          (option): Part => ({
            tool: { kind: "connector", connectorOptionId: option.id },
            icon: "🔗",
            label: t("powerDefence.library.connector", { ports: option.ports }),
            detail: t("powerDefence.library.connectorCost", { cost: option.cost }),
          }),
        ),
        { tool: { kind: "erase" }, icon: "🗑️", label: t("powerDefence.library.erase"), detail: t("powerDefence.library.eraseDetail") },
      ],
    },
  ];

  const selected = tool ? toolKey(tool) : null;
  return (
    <ScrollArea type="auto" scrollbarSize={8} offsetScrollbars="x" data-testid="pd-library" aria-label={t("powerDefence.library.title")}>
      <Group wrap="nowrap" align="flex-start" gap="lg" pb={4}>
        {groups.map((group) => (
          <Stack key={group.key} gap={4}>
            <Text size="xs" fw={600} c="dimmed" style={{ whiteSpace: "nowrap" }}>
              {t(`powerDefence.library.group.${group.key}`)}
            </Text>
            <Group wrap="nowrap" gap="xs">
              {group.parts.map((part) => {
                const key = toolKey(part.tool);
                const active = key === selected;
                return (
                  <Button
                    key={key}
                    data-testid={`pd-part-${key}`}
                    aria-pressed={active}
                    variant={active ? "filled" : "default"}
                    disabled={part.disabled && !active}
                    h="auto"
                    py={6}
                    px="sm"
                    onClick={() => props.onSelect(active ? null : part.tool)}
                  >
                    <Stack gap={0} align="flex-start">
                      <Text size="sm" fw={600} style={{ whiteSpace: "nowrap" }}>
                        <span aria-hidden="true">{part.icon} </span>
                        {part.label}
                      </Text>
                      <Text size="xs" c={active ? undefined : "dimmed"} style={{ whiteSpace: "nowrap" }}>
                        {part.detail}
                      </Text>
                    </Stack>
                  </Button>
                );
              })}
            </Group>
          </Stack>
        ))}
      </Group>
    </ScrollArea>
  );
}
