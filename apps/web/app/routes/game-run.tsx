import { Alert, Badge, Button, Card, Code, Group, List, Stack, Text, Title } from "@mantine/core";
import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";
import { Link, useLoaderData } from "react-router";
import {
  DEFAULT_LOCALE,
  FORMULAS,
  formatNumber,
  formatPercent,
  formatQuantity,
  isLocale,
  type Locale,
  type powerDefence,
} from "@elektro/shared";
import type { BreadcrumbHandle } from "../components/app-shell/breadcrumbs";
import { Eyebrow, GAME, GameScreen } from "../components/game/game-theme";
import { localePath } from "../i18n/locale";
import { ApiError, apiFetch } from "../lib/api";
import { loadName } from "../lib/power-defence-build";
import { formatStepValue, formatTolerance } from "../lib/practice-format";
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
  result: powerDefence.PredictionResult;
  hasNight: boolean;
  night: { outcome: powerDefence.NightOutcome } | null;
}

/**
 * The results screen of a power-defence run (docs/POWER_DEFENCE.md §7.3, PD5):
 * the server's verdict on the prediction, the worked calculation and what
 * happened at power-on, then the night's outcome as the server replayed it
 * (PD4). Also the History entry's target, for the player and (read-only) for
 * teachers.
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
const VERDICT_COLOR = { correct: "green", close: "yellow", incorrect: "red" } as const;

export default function PowerDefenceRun() {
  const { t } = useTranslation();
  const { locale, user } = useLayoutData();
  const { run } = useLoaderData<typeof loader>();
  const { result } = run;
  const value = (number: number) => formatStepValue(number, result.unit, locale, t);
  const tolerance = formatTolerance(result.tolerance, locale, t, result.unit === "percent" ? "percent" : "final");
  const nameOf = (loadId: string) => {
    const name = loadName(run.loads, loadId);
    return name ? t(`powerDefence.load.${name.kind}`, name) : loadId;
  };
  /** Cables and circuits are numbered as in the build panel. */
  const cableNo = (cableId: string) => run.design.cables.findIndex((cable) => cable.id === cableId) + 1;
  const circuitNo = (circuitId: string) => run.design.circuits.findIndex((circuit) => circuit.id === circuitId) + 1;
  const target = "loadId" in result && result.loadId ? nameOf(result.loadId) : "";
  const own = user?.id === run.userId;
  const { powerOn } = result;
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

      <Alert
        role="status"
        variant="light"
        color={VERDICT_COLOR[result.verdict]}
        title={t(`powerDefence.results.verdict.${result.verdict}`)}
        data-testid="pd-verdict"
        data-verdict={result.verdict}
      >
        <Stack gap={4}>
          <Text>{t(`powerDefence.predict.question.${result.quantity}`, { load: target })}</Text>
          <Text>
            {t("powerDefence.results.answer", { value: value(result.answer) })}
          </Text>
          <Text fw={600} data-testid="pd-expected">
            {t("powerDefence.results.expected", { value: value(result.expected) })}
          </Text>
          {tolerance && (
            <Text size="sm" c="dimmed">
              {t("practice.step.tolerance", { value: tolerance })}
            </Text>
          )}
        </Stack>
      </Alert>

      <Card withBorder padding="md" radius="md" data-testid="pd-worked">
        <Stack gap="sm">
          <Title order={4}>{t("powerDefence.results.worked")}</Title>
          <Stack gap="sm" component="ol" style={{ listStyle: "none", padding: 0, margin: 0 }}>
            {result.worked.map((step, index) => (
              <Stack key={index} gap={4} component="li">
                <Group gap="xs" wrap="nowrap" align="flex-start">
                  <Badge circle variant="outline" color={GAME.live} style={{ flexShrink: 0 }}>
                    {index + 1}
                  </Badge>
                  <Text size="sm">{stepLabel(step, nameOf, cableNo, t)}</Text>
                </Group>
                <Code>{FORMULAS[step.formulaId].expression}</Code>
                <Text size="sm" fw={600}>
                  {substitution(step, locale)}
                </Text>
              </Stack>
            ))}
          </Stack>
        </Stack>
      </Card>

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

      <Text size="sm" c="dimmed" data-testid="pd-progress-note">
        {t(result.correct ? "powerDefence.results.progressCorrect" : "powerDefence.results.progressWrong", {
          topic: t(`topic.${result.topicId}`),
        })}
      </Text>

      <Stack gap="xs">
        {own && (
          <Button
            component={Link}
            fullWidth
            color={GAME.live}
            autoContrast
            to={localePath(locale, `game/power-defence/${run.levelId}/build`)}
          >
            {t("powerDefence.results.again")}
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

function stepLabel(
  step: powerDefence.WorkedStep,
  nameOf: (loadId: string) => string,
  cableNo: (cableId: string) => number,
  t: TFunction,
): string {
  switch (step.kind) {
    case "load-current":
      return t("powerDefence.worked.loadCurrent", { load: nameOf(step.loadId) });
    case "current-sum":
      return t("powerDefence.worked.currentSum");
    case "run-current":
      return t("powerDefence.worked.runCurrent", { n: cableNo(step.cableId), loads: step.loadIds.map(nameOf).join(", ") });
    case "run-resistance":
      return t("powerDefence.worked.runResistance", { n: cableNo(step.cableId) });
    case "run-drop":
      return t("powerDefence.worked.runDrop", { n: cableNo(step.cableId) });
    case "drop-sum":
      return t("powerDefence.worked.dropSum");
    case "drop-percent":
      return t("powerDefence.worked.dropPercent");
  }
}

/** The formula with the numbers put in, e.g. "115 W / (230 V · 1) = 0,5 A". */
function substitution(step: powerDefence.WorkedStep, locale: Locale): string {
  const q = (value: number, unit: string) => formatQuantity(value, unit, locale, PRECISION);
  const n = (value: number) => formatNumber(value, locale, PRECISION);
  const amps = (values: number[]) => values.map((value) => q(value, "A")).join(" + ");
  switch (step.kind) {
    case "load-current":
      return `${q(step.power_W, "W")} / (${q(step.voltage_V, "V")} · ${n(step.powerFactor)}) = ${q(step.current_A, "A")}`;
    case "current-sum":
    case "run-current":
      return `${amps(step.currents)} = ${q(step.current_A, "A")}`;
    case "run-resistance":
      return `${n(step.resistivity_ohm_mm2_per_m)} Ω·mm²/m · ${q(step.length_m, "m")} / ${q(step.crossSection_mm2, "mm²")} = ${q(step.resistance_ohm, "Ω")}`;
    case "run-drop":
      return `${n(step.phaseFactor)} · ${q(step.resistance_ohm, "Ω")} · ${q(step.current_A, "A")} · ${n(step.powerFactor)} = ${q(step.drop_V, "V")}`;
    case "drop-sum":
      return `${step.drops.map((drop) => q(drop, "V")).join(" + ")} = ${q(step.drop_V, "V")}`;
    case "drop-percent":
      return `${q(step.drop_V, "V")} / ${q(step.voltage_V, "V")} · 100 = ${formatPercent(step.percent, locale, PRECISION)}`;
  }
}
