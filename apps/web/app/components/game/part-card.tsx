import { useState } from "react";
import { Anchor, Button, Group, Stack, Text } from "@mantine/core";
import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";
import { Link } from "react-router";
import { formatPercent, formatQuantity, powerDefence, type Locale } from "@elektro/shared";
import { localePath } from "../../i18n/locale";
import { GameModal } from "./game-modal";
import { Eyebrow, GAME } from "./game-theme";

type Level = powerDefence.PlayableLevel;

/** The level data of a part (class B, from the level file), one line each. */
export function partData(level: Level, partId: string, locale: Locale, t: TFunction): string[] {
  const list = (values: string[]) => values.join(", ");
  switch (partId) {
    case "lamp":
    case "heat-tower": {
      const options = level.loadOptions.filter((option) => option.kind === partId);
      return [
        t("powerDefence.partCard.data.power", { value: list(options.map((o) => formatQuantity(o.power_W, "W", locale))) }),
        ...options.flatMap((o) =>
          o.maxVoltageDropPercent === undefined
            ? []
            : [t("powerDefence.partCard.data.maxDrop", { value: formatPercent(o.maxVoltageDropPercent, locale) })],
        ),
      ];
    }
    case "mcb":
      return [
        t("powerDefence.partCard.data.ratings", {
          value: list(level.breakerOptions.map((o) => formatQuantity(o.rating_A, "A", locale))),
        }),
        t("powerDefence.partCard.data.slots", { value: level.board.slots }),
      ];
    case "cable":
      return [
        t("powerDefence.partCard.data.sizes", {
          value: list(level.cableOptions.map((o) => formatQuantity(o.crossSection_mm2, "mm²", locale))),
        }),
        t("powerDefence.partCard.data.cellLength", { value: formatQuantity(level.grid.cellLength_m, "m", locale) }),
      ];
    case "junction-box":
      return [t("powerDefence.partCard.data.cost", { value: level.junctionBox.cost })];
    case "connector":
      return [t("powerDefence.partCard.data.ports", { value: list(level.connectorOptions.map((o) => String(o.ports))) })];
    default:
      return [];
  }
}

/** One part's card: its game role, its real wiring, the level's data and the theory behind it. */
export function PartCard(props: { level: Level; partId: string; locale: Locale }) {
  const { t } = useTranslation();
  const { level, partId, locale } = props;
  const part = powerDefence.catalogPart(partId);
  const data = partData(level, partId, locale, t);
  return (
    <Stack gap="md" data-testid={`pd-part-card-${partId}`}>
      <Stack gap={2}>
        <Eyebrow color={GAME.live}>{t("powerDefence.partCard.eyebrow", { tier: part?.unlockTier ?? level.tier })}</Eyebrow>
        <Text size="xl" fw={700}>
          {t(`powerDefence.part.${partId}.name`)}
        </Text>
        {part && (
          <Text size="sm" c="dimmed">
            {t(`powerDefence.library.category.${part.category}`)}
            {part.topicId && ` · ${t(`topic.${part.topicId}`)}`}
          </Text>
        )}
      </Stack>
      <Stack gap={4}>
        <Eyebrow>{t("powerDefence.partCard.game")}</Eyebrow>
        <Text>{t(`powerDefence.part.${partId}.game`)}</Text>
      </Stack>
      <Stack gap={4} p="sm" style={{ borderRadius: 10, background: GAME.night, border: `1px solid ${GAME.line}` }}>
        <Eyebrow>{t("powerDefence.partCard.real")}</Eyebrow>
        <Text size="sm">{t(`powerDefence.part.${partId}.real`)}</Text>
      </Stack>
      {data.length > 0 && (
        <Stack gap={4}>
          <Eyebrow>{t("powerDefence.partCard.data.title")}</Eyebrow>
          {data.map((line) => (
            <Text key={line} size="sm" ff="monospace">
              {line}
            </Text>
          ))}
        </Stack>
      )}
      {part?.topicId && (
        <Anchor component={Link} to={localePath(locale, `topics/${part.topicId}`)} c={GAME.live} fw={600}>
          {t("powerDefence.partCard.theory", { topic: t(`topic.${part.topicId}`) })}
        </Anchor>
      )}
    </Stack>
  );
}

/** The cards of a level's new parts, one after the other (shown at the start of the build). */
export function PartCardsModal(props: {
  opened: boolean;
  level: Level;
  partIds: string[];
  locale: Locale;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const [index, setIndex] = useState(0);
  const { partIds } = props;
  const partId = partIds[Math.min(index, partIds.length - 1)];
  const last = index >= partIds.length - 1;
  const close = () => {
    setIndex(0);
    props.onClose();
  };
  if (!partId) return null;
  return (
    <GameModal
      opened={props.opened}
      onClose={close}
      title={partIds.length > 1 ? t("powerDefence.partCard.pager", { n: index + 1, total: partIds.length }) : t("powerDefence.partCard.title")}
      testId="pd-part-cards"
    >
      <Stack gap="lg">
        <PartCard level={props.level} partId={partId} locale={props.locale} />
        <Group grow>
          {partIds.length > 1 && !last && (
            <Button variant="default" onClick={close}>
              {t("powerDefence.partCard.skip")}
            </Button>
          )}
          <Button
            color={GAME.select}
            autoContrast
            data-testid="pd-part-cards-next"
            onClick={() => (last ? close() : setIndex(index + 1))}
          >
            {last ? t("powerDefence.partCard.done") : t("powerDefence.partCard.next")}
          </Button>
        </Group>
      </Stack>
    </GameModal>
  );
}
