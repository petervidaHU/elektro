import { Badge, Card, Group, SimpleGrid, Stack, Text, Title } from "@mantine/core";
import { useTranslation } from "react-i18next";
import { Link, useLoaderData } from "react-router";
import { DEFAULT_LOCALE, isLocale } from "@elektro/shared";
import type { BreadcrumbHandle } from "../components/app-shell/breadcrumbs";
import { Eyebrow, GAME, GameScreen } from "../components/game/game-theme";
import { localePath } from "../i18n/locale";
import { apiFetch } from "../lib/api";
import { requireUser } from "../lib/session";
import { useLayoutData } from "../lib/use-layout-data";
import type { Route } from "./+types/game-power-defence";

interface LevelCard {
  id: string;
  tier: number;
  topics: string[];
  locked: boolean;
  unreviewed: boolean;
  /** Tables a locked level waits for (staff only). */
  unmet: string[];
}

/** Power-defence level list (docs/POWER_DEFENCE.md §7.2). Login only, like practice. */
export async function loader({ request, params }: Route.LoaderArgs) {
  await requireUser(request, isLocale(params.locale) ? params.locale : DEFAULT_LOCALE);
  return apiFetch<{ levels: LevelCard[] }>(request, "/api/game/power-defence/levels");
}

export const handle: BreadcrumbHandle = {
  breadcrumbs: () => [{ labelKey: "powerDefence.title" }],
};

export default function PowerDefenceLevels() {
  const { t } = useTranslation();
  const { locale } = useLayoutData();
  const { levels } = useLoaderData<typeof loader>();

  return (
    <GameScreen testId="pd-levels">
    <Stack gap="lg">
      <Stack gap={4}>
        <Eyebrow color={GAME.live}>{t("powerDefence.eyebrow")}</Eyebrow>
        <Title order={2}>{t("powerDefence.title")}</Title>
        <Text c="dimmed">{t("powerDefence.intro")}</Text>
      </Stack>
      {levels.length === 0 && <Text>{t("powerDefence.noLevels")}</Text>}
      <SimpleGrid cols={{ base: 1, sm: 2 }} spacing="md">
        {levels.map((level) => {
          const body = (
            <Stack gap="xs">
              <Group justify="space-between" wrap="nowrap">
                <Text fw={600}>{t(`powerDefence.levels.${level.id}.title`)}</Text>
                <Badge variant="outline" color={GAME.live}>
                  {t("powerDefence.tier", { tier: level.tier })}
                </Badge>
              </Group>
              <Text size="sm" c="dimmed">
                {level.topics.map((topic) => t(`topic.${topic}`)).join(" · ")}
              </Text>
              <Group gap="xs">
                {level.locked && <Badge color="gray">{t("powerDefence.comingSoon")}</Badge>}
                {level.unreviewed && <Badge color="orange">{t("powerDefence.unreviewed")}</Badge>}
              </Group>
              {level.unmet.length > 0 && (
                <Text size="sm">
                  {t("powerDefence.waitsFor", {
                    tables: level.unmet.map((key) => t(`referenceTables.required.${key}`)).join(", "),
                  })}
                </Text>
              )}
            </Stack>
          );
          return level.locked && level.unmet.length === 0 ? (
            <Card key={level.id} withBorder padding="md" radius="md" opacity={0.7}>
              {body}
            </Card>
          ) : (
            <Card
              key={level.id}
              component={Link}
              to={localePath(locale, `game/power-defence/${level.id}`)}
              withBorder
              padding="md"
              radius="md"
              data-testid={`pd-level-${level.id}`}
            >
              {body}
            </Card>
          );
        })}
      </SimpleGrid>
    </Stack>
    </GameScreen>
  );
}
