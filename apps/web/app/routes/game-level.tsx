import type { ReactNode } from "react";
import { Anchor, Badge, Button, Group, SimpleGrid, Stack, Text, Title } from "@mantine/core";
import { useTranslation } from "react-i18next";
import { Form, Link, redirect, useLoaderData, useNavigation } from "react-router";
import { DEFAULT_LOCALE, formatPercent, formatQuantity, isLocale, powerDefence } from "@elektro/shared";
import type { BreadcrumbHandle } from "../components/app-shell/breadcrumbs";
import { Eyebrow, GAME, GameScreen } from "../components/game/game-theme";
import { PowerDefenceCanvas } from "../components/game/power-defence-canvas";
import { localePath } from "../i18n/locale";
import { apiFetch } from "../lib/api";
import { campaignBuildPath, type CampaignView } from "../lib/power-defence-campaign";
import { requireUser } from "../lib/session";
import { useLayoutData } from "../lib/use-layout-data";
import type { Route } from "./+types/game-level";

type Level = powerDefence.PlayableLevel;

/**
 * The level briefing (docs/POWER_DEFENCE.md §7.4b, screen 1): the customer's
 * request, the job spec (class-B values), a preview of the yard,
 * and the new parts. A level with nights is played as a campaign (§7.4c):
 * "Új játék" starts one, "Folytatás" opens the active one's next day. A level
 * without nights opens the build directly.
 */
export async function loader({ request, params }: Route.LoaderArgs) {
  await requireUser(request, isLocale(params.locale) ? params.locale : DEFAULT_LOCALE);
  const data = await apiFetch<{ level: Level; locked: boolean; unreviewed: boolean; activeCampaignId: string | null }>(
    request,
    `/api/game/power-defence/levels/${encodeURIComponent(params.levelId)}`,
  );
  const active = data.activeCampaignId
    ? (await apiFetch<{ campaign: CampaignView }>(request, `/api/game/campaigns/${data.activeCampaignId}`)).campaign
    : null;
  return { ...data, active };
}

/** "Új játék": the API starts a campaign (and abandons the active one); its first day opens. */
export async function action({ request, params }: Route.ActionArgs) {
  const locale = isLocale(params.locale) ? params.locale : DEFAULT_LOCALE;
  const { campaign } = await apiFetch<{ campaign: CampaignView }>(request, "/api/game/campaigns", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ levelId: params.levelId }),
  });
  return redirect(localePath(locale, campaignBuildPath(params.levelId, campaign.id)));
}

export const handle: BreadcrumbHandle = {
  breadcrumbs: (data) => {
    const id = (data as { level?: Level } | undefined)?.level?.id ?? "";
    return [
      { labelKey: "powerDefence.title", path: "game/power-defence" },
      { labelKey: `powerDefence.levels.${id}.title` },
    ];
  },
};

function Section(props: { title: string; color?: string; children: ReactNode; testId?: string }) {
  return (
    <Stack
      gap="xs"
      p="md"
      style={{ borderRadius: 12, background: GAME.ground, border: `1px solid ${GAME.line}` }}
      data-testid={props.testId}
    >
      <Eyebrow color={props.color}>{props.title}</Eyebrow>
      {props.children}
    </Stack>
  );
}

function SpecRow(props: { label: string; value: string }) {
  return (
    <Group justify="space-between" wrap="nowrap" gap="sm">
      <Text size="sm" c="dimmed">
        {props.label}
      </Text>
      <Text size="sm" ff="monospace" fw={600} ta="right">
        {props.value}
      </Text>
    </Group>
  );
}

export default function PowerDefenceBriefing() {
  const { t } = useTranslation();
  const { locale } = useLayoutData();
  const { level, locked, unreviewed, active } = useLoaderData<typeof loader>();
  const navigation = useNavigation();
  const campaign = level.nights.length > 0;
  const kindName = (kind: powerDefence.LoadKind) => t(`powerDefence.part.${kind}.name`);

  return (
    <GameScreen testId="pd-briefing">
      <Stack gap="md">
        <Stack gap={4}>
          <Eyebrow color={GAME.live}>{t("powerDefence.briefing.eyebrow", { tier: level.tier })}</Eyebrow>
          <Title order={2}>{t(`powerDefence.levels.${level.id}.title`)}</Title>
          <Text size="sm" c="dimmed">
            {level.topics.map((topic) => t(`topic.${topic}`)).join(" · ")}
          </Text>
          <Group gap="xs">
            {unreviewed && <Badge color="orange">{t("powerDefence.unreviewed")}</Badge>}
            {locked && <Badge color="gray">{t("powerDefence.comingSoon")}</Badge>}
          </Group>
        </Stack>

        <SimpleGrid cols={{ base: 1, sm: 2 }} spacing="md">
          <Stack gap="md">
            <Section title={t("powerDefence.briefing.client")}>
              <Text fs="italic">{t(`powerDefence.levels.${level.id}.request`)}</Text>
              <Text size="sm">{t(`powerDefence.levels.${level.id}.brief`)}</Text>
            </Section>

            <Section title={t("powerDefence.briefing.spec")} testId="pd-spec">
              <SpecRow
                label={t("powerDefence.briefing.supply")}
                value={t("powerDefence.briefing.supplyValue", {
                  voltage: formatQuantity(level.supply.nominalVoltage_V, "V", locale),
                })}
              />
              <SpecRow
                label={t("powerDefence.briefing.mainBreaker")}
                value={formatQuantity(level.supply.mainBreaker.rating_A, "A", locale)}
              />
              {level.loadOptions.flatMap((option) =>
                option.maxVoltageDropPercent === undefined
                  ? []
                  : [
                      <SpecRow
                        key={option.id}
                        label={t("powerDefence.briefing.maxDrop", { load: kindName(option.kind) })}
                        value={formatPercent(option.maxVoltageDropPercent, locale)}
                      />,
                    ],
              )}
              <SpecRow
                label={t("powerDefence.briefing.cellLength")}
                value={formatQuantity(level.grid.cellLength_m, "m", locale)}
              />
              <SpecRow
                label={t(campaign ? "powerDefence.briefing.startWallet" : "powerDefence.briefing.budget")}
                value={String(level.economy.startBudget)}
              />
              {campaign && (
                <SpecRow label={t("powerDefence.briefing.nights")} value={String(level.nights.length)} />
              )}
              <Text size="xs" c="dimmed">
                {t("powerDefence.briefing.specNote")}
              </Text>
            </Section>
          </Stack>

          <Stack gap="xs">
            <PowerDefenceCanvas
              grid={level.grid}
              board={{ cell: level.board.cell, slots: level.board.slots, used: 0 }}
              structures={level.structures}
              crates={level.crates}
              loads={[]}
              boxes={[]}
              cables={[]}
              starts={[]}
              selectedStart={null}
              pendingRoute={null}
              label={t("powerDefence.build.canvasLabel")}
              labels={{ store: t("powerDefence.map.store") }}
              testId="pd-preview"
            />
            <Text size="xs" c="dimmed" ff="monospace">
              {t("powerDefence.briefing.preview")}
            </Text>
          </Stack>
        </SimpleGrid>

        {level.newParts.length > 0 && (
          <Section title={t("powerDefence.briefing.newParts")} color={GAME.live} testId="pd-new-parts">
            {level.newParts.map((partId) => {
              const part = powerDefence.catalogPart(partId);
              return (
                <Group key={partId} justify="space-between" wrap="nowrap" gap="sm">
                  <Stack gap={0}>
                    <Text size="sm" fw={600}>
                      {t(`powerDefence.part.${partId}.name`)}
                    </Text>
                    <Text size="xs" c="dimmed">
                      {t(`powerDefence.part.${partId}.short`)}
                    </Text>
                  </Stack>
                  {part?.topicId && (
                    <Anchor
                      component={Link}
                      to={localePath(locale, `topics/${part.topicId}`)}
                      size="sm"
                      c={GAME.live}
                      style={{ flexShrink: 0, minHeight: 44, display: "flex", alignItems: "center" }}
                    >
                      {t("powerDefence.briefing.theory")}
                    </Anchor>
                  )}
                </Group>
              );
            })}
          </Section>
        )}

        {active && (
          <Button
            component={Link}
            to={localePath(locale, campaignBuildPath(level.id, active.id))}
            size="lg"
            color={GAME.live}
            autoContrast
            data-testid="pd-continue"
          >
            {t("powerDefence.briefing.continue", { night: active.night + 1, count: active.nightCount })}
          </Button>
        )}
        {campaign ? (
          <Form method="post">
            <Button
              type="submit"
              fullWidth
              size="lg"
              variant={active ? "default" : "filled"}
              color={GAME.live}
              autoContrast
              loading={navigation.state !== "idle"}
              data-testid="pd-start-build"
            >
              {t(active ? "powerDefence.briefing.restart" : "powerDefence.briefing.newGame")}
            </Button>
          </Form>
        ) : (
          <Button
            component={Link}
            to={localePath(locale, `game/power-defence/${level.id}/build`)}
            size="lg"
            color={GAME.live}
            autoContrast
            data-testid="pd-start-build"
          >
            {t("powerDefence.briefing.start")}
          </Button>
        )}
      </Stack>
    </GameScreen>
  );
}
