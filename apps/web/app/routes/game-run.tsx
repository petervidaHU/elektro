import { Button, Card, Group, List, Stack, Text, Title } from "@mantine/core";
import { useTranslation } from "react-i18next";
import { Link, useLoaderData } from "react-router";
import {
  DEFAULT_LOCALE,
  formatNumber,
  formatQuantity,
  isLocale,
  type powerDefence,
} from "@elektro/shared";
import type { BreadcrumbHandle } from "../components/app-shell/breadcrumbs";
import { Eyebrow, GAME, GameScreen } from "../components/game/game-theme";
import { localePath } from "../i18n/locale";
import { ApiError, apiFetch } from "../lib/api";
import { loadName } from "../lib/power-defence-build";
import { campaignBuildPath, type CampaignNightView } from "../lib/power-defence-campaign";
import { requireUser } from "../lib/session";
import { useLayoutData } from "../lib/use-layout-data";
import type { Route } from "./+types/game-run";

interface RunView {
  id: string;
  userId: string;
  levelId: string;
  tier: number | null;
  loads: { id: string; kind: powerDefence.LoadKind }[];
  createdAt: string;
  design: powerDefence.Design;
  result: { powerOn: powerDefence.PowerOnSummary };
  hasNight: boolean;
  night: { outcome: powerDefence.NightOutcome; campaign?: CampaignNightView } | null;
  campaignId: string | null;
  nightIndex: number | null;
}

/**
 * The results screen of a power-defence run (docs/POWER_DEFENCE.md §7.3):
 * what happened at power-on, then the night's outcome as the server replayed
 * it (PD4); on a campaign night, the dawn: the income and the wallet, and
 * the next day (§7.4c). Also the History entry's target, for the player and (read-only)
 * for teachers.
 */
export async function loader({ request, params }: Route.LoaderArgs) {
  await requireUser(request, isLocale(params.locale) ? params.locale : DEFAULT_LOCALE);
  try {
    return await apiFetch<{ run: RunView }>(request, `/api/game/runs/${encodeURIComponent(params.runId)}`);
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) throw new Response(null, { status: 404 });
    throw error;
  }
}

export const handle: BreadcrumbHandle = {
  breadcrumbs: (data) => {
    const id = (data as { run?: RunView } | undefined)?.run?.levelId ?? "";
    return [
      { labelKey: "powerDefence.title", path: "game/power-defence" },
      { labelKey: `powerDefence.levels.${id}.title`, path: `game/power-defence/${id}` },
      { labelKey: "powerDefence.results.title" },
    ];
  },
};

const PRECISION = { maximumSignificantDigits: 4 } as const;

export default function PowerDefenceRun() {
  const { t } = useTranslation();
  const { locale, user } = useLayoutData();
  const { run } = useLoaderData<typeof loader>();
  const nameOf = (loadId: string) => {
    const name = loadName(run.loads, loadId);
    return name ? t(`powerDefence.load.${name.kind}`, name) : loadId;
  };
  /** Cables and circuits are numbered as in the build panel. */
  const cableNo = (cableId: string) => run.design.cables.findIndex((cable) => cable.id === cableId) + 1;
  const circuitNo = (circuitId: string) => run.design.circuits.findIndex((circuit) => circuit.id === circuitId) + 1;
  const own = user?.id === run.userId;
  const { powerOn } = run.result;
  const wiring = powerOn.wiring;
  const wiringWell =
    !wiring ||
    (wiring.faults.length === 0 && wiring.nPeJoinedBoxIds.length === 0 && wiring.loadIssues.length === 0 && wiring.darkLoadIds.length === 0);
  const allWell =
    !powerOn.mainOverloaded && powerOn.overloadedCircuitIds.length === 0 && powerOn.loadsOverLimit.length === 0 && wiringWell;
  const boxName = (boxId: string) => t("powerDefence.boxName", { n: run.design.boxes.findIndex((box) => box.id === boxId) + 1 });

  return (
    <GameScreen testId="pd-results">
    <Stack gap="md">
      <Stack gap={4}>
        <Eyebrow color={GAME.select}>{t("powerDefence.results.eyebrow")}</Eyebrow>
        <Title order={2}>{t("powerDefence.results.title")}</Title>
        <Text c="dimmed">{t(`powerDefence.levels.${run.levelId}.title`)}</Text>
      </Stack>

      <Card withBorder padding="md" radius="md" data-testid="pd-power-on-result">
        <Stack gap="xs">
          <Title order={4}>{t("powerDefence.results.powerOn")}</Title>
          {allWell ? (
            <Text>{t("powerDefence.results.allWell")}</Text>
          ) : (
            <List>
              {powerOn.mainOverloaded && <List.Item>{t("powerDefence.results.mainOverloaded")}</List.Item>}
              {powerOn.overloadedCircuitIds.map((id) => (
                <List.Item key={id}>{t("powerDefence.results.circuitOverloaded", { circuit: t("powerDefence.circuit", { n: circuitNo(id) }) })}</List.Item>
              ))}
              {powerOn.loadsOverLimit.map((id) => (
                <List.Item key={id}>{t("powerDefence.results.loadOverLimit", { load: nameOf(id) })}</List.Item>
              ))}
              {wiring?.faults.map((fault) => {
                const breakers = [
                  ...(fault.mainTripped ? [t("powerDefence.results.mainBreaker")] : []),
                  ...fault.trippedCircuitIds.map((id) => t("powerDefence.results.circuitBreaker", { n: circuitNo(id) })),
                ];
                return (
                  <List.Item key={`${fault.boxId}-${fault.kind}`} data-testid="pd-wiring-fault">
                    {t(`powerDefence.results.wiringFault.${fault.kind}`, {
                      box: boxName(fault.boxId),
                      current: formatQuantity(fault.shortCircuitCurrent_A, "A", locale, PRECISION),
                    })}{" "}
                    {breakers.length > 0
                      ? t("powerDefence.results.tripped", { breakers: breakers.join(", ") })
                      : t("powerDefence.results.notCleared")}
                  </List.Item>
                );
              })}
              {wiring?.nPeJoinedBoxIds.map((id) => (
                <List.Item key={`npe-${id}`}>{t("powerDefence.results.nPeJoined", { box: boxName(id) })}</List.Item>
              ))}
              {wiring?.loadIssues.flatMap(({ loadId, issues }) =>
                issues.map((issue) => (
                  <List.Item key={`${loadId}-${issue}`} data-testid="pd-load-issue">
                    {t(`powerDefence.results.loadIssue.${issue}`, { load: nameOf(loadId) })}
                  </List.Item>
                )),
              )}
              {wiring && wiring.darkLoadIds.length > 0 && (
                <List.Item data-testid="pd-dark-loads">
                  {t("powerDefence.results.dark", { loads: wiring.darkLoadIds.map(nameOf).join(", ") })}
                </List.Item>
              )}
            </List>
          )}
        </Stack>
      </Card>

      {run.hasNight && (
        <Card withBorder padding="md" radius="md" data-testid="pd-night-result">
          <Stack gap="xs">
            <Title order={4}>{t("powerDefence.results.night.title")}</Title>
            {run.night ? (
              <NightSummary outcome={run.night.outcome} cableNo={cableNo} />
            ) : (
              <>
                <Text>{t("powerDefence.results.night.notPlayed")}</Text>
                {own && (
                  <Button
                    component={Link}
                    color={GAME.threat}
                    to={localePath(locale, `game/power-defence/runs/${run.id}/night`)}
                    data-testid="pd-night-play"
                  >
                    {t("powerDefence.results.night.play")}
                  </Button>
                )}
              </>
            )}
          </Stack>
        </Card>
      )}

      {run.night?.campaign && run.campaignId && (
        <Dawn campaign={run.night.campaign} buildPath={own ? campaignBuildPath(run.levelId, run.campaignId) : null} />
      )}

      <Stack gap="xs">
        {own && (
          <Button
            component={Link}
            fullWidth
            color={GAME.live}
            variant={run.campaignId ? "default" : "filled"}
            autoContrast
            to={localePath(locale, run.campaignId ? `game/power-defence/${run.levelId}` : `game/power-defence/${run.levelId}/build`)}
          >
            {t(run.campaignId ? "powerDefence.results.toLevel" : "powerDefence.results.again")}
          </Button>
        )}
        <Button component={Link} fullWidth variant="default" to={localePath(locale, "game/power-defence")}>
          {t("powerDefence.results.levels")}
        </Button>
      </Stack>
    </Stack>
    </GameScreen>
  );
}

function NightSummary(props: { outcome: powerDefence.NightOutcome; cableNo: (cableId: string) => number }) {
  const { t } = useTranslation();
  const { locale } = useLayoutData();
  const { outcome } = props;
  const n = (value: number) => formatNumber(value, locale, { maximumFractionDigits: 0 });
  return (
    <Stack gap={4}>
      <Text fw={700} c={outcome.survived ? GAME.live : GAME.threat} data-testid="pd-night-verdict" data-survived={outcome.survived}>
        {t(outcome.survived ? "powerDefence.results.night.survived" : "powerDefence.results.night.lost")}
      </Text>
      <List>
        <List.Item data-testid="pd-night-crates-saved">
          {t("powerDefence.results.night.crates", { n: n(outcome.cratesSaved), total: n(outcome.cratesTotal) })}
        </List.Item>
        <List.Item>
          {t("powerDefence.results.night.store", { n: n(Math.max(0, outcome.storeHealth)), max: n(outcome.storeHealthMax) })}
        </List.Item>
        <List.Item>{t("powerDefence.results.night.killed", { n: n(outcome.zombiesKilled), total: n(outcome.zombiesTotal) })}</List.Item>
        <List.Item>{t("powerDefence.results.night.trips", { n: n(outcome.trips) })}</List.Item>
        {outcome.bittenCableIds.length > 0 && (
          <List.Item>
            {t("powerDefence.results.night.bitten", {
              cables: outcome.bittenCableIds.map((id) => t("powerDefence.results.cableNo", { n: props.cableNo(id) })).join(", "),
            })}
          </List.Item>
        )}
      </List>
    </Stack>
  );
}

/**
 * The dawn of a campaign night (§7.4c): the income line by line, what the day
 * cost and the wallet for the next morning; then the next day, the same
 * morning again (lost) or the win.
 */
function Dawn(props: { campaign: CampaignNightView; buildPath: string | null }) {
  const { t } = useTranslation();
  const { locale } = useLayoutData();
  const { campaign } = props;
  const { income, cost } = campaign;
  const night = { night: campaign.night + 1, count: campaign.nightCount };
  const row = (label: string, value: string, testId?: string) => (
    <Group justify="space-between" wrap="nowrap" gap="sm" data-testid={testId}>
      <Text size="sm">{label}</Text>
      <Text size="sm" ff="monospace" fw={600}>
        {value}
      </Text>
    </Group>
  );
  const signed = (value: number) => (value > 0 ? `+${value}` : String(value));

  return (
    <Card withBorder padding="md" radius="md" data-testid="pd-dawn" data-status={campaign.status}>
      <Stack gap="xs">
        <Eyebrow color={campaign.status === "lost" ? GAME.threat : GAME.live}>{t("powerDefence.dawn.eyebrow", night)}</Eyebrow>
        <Title order={4}>{t(`powerDefence.dawn.title.${campaign.status}`, night)}</Title>
        {campaign.status === "lost" ? (
          <Text size="sm">{t("powerDefence.dawn.lost")}</Text>
        ) : (
          <>
            {row(t("powerDefence.dawn.nightPay"), signed(income.nightPay))}
            {row(
              t("powerDefence.dawn.crates", { count: income.cratesSaved }),
              signed(income.cratePay),
            )}
            {row(
              income.cleanBonus > 0 ? t("powerDefence.dawn.cleanBonus") : t("powerDefence.dawn.noCleanBonus"),
              signed(income.cleanBonus),
            )}
            {row(t("powerDefence.dawn.income"), signed(income.total), "pd-dawn-income")}
            {row(t("powerDefence.dawn.dayCost"), signed(-cost.net))}
          </>
        )}
        {row(t("powerDefence.dawn.wallet"), formatNumber(campaign.wallet, locale), "pd-dawn-wallet")}
        {props.buildPath && campaign.status !== "won" && (
          <Button
            component={Link}
            to={localePath(locale, props.buildPath)}
            color={campaign.status === "lost" ? GAME.threat : GAME.live}
            autoContrast
            data-testid="pd-next-day"
          >
            {t(campaign.status === "lost" ? "powerDefence.dawn.retry" : "powerDefence.dawn.nextDay", {
              night: campaign.night + 2,
            })}
          </Button>
        )}
      </Stack>
    </Card>
  );
}
