import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import {
  Alert,
  Badge,
  Button,
  Card,
  Drawer,
  Group,
  SegmentedControl,
  Stack,
  Table,
  Text,
  Title,
} from "@mantine/core";
import { useTranslation } from "react-i18next";
import { Form, redirect, useActionData, useLoaderData, useNavigation } from "react-router";
import {
  DEFAULT_LOCALE,
  ERROR_CODES,
  formatPercent,
  formatQuantity,
  isLocale,
  parseLocaleNumber,
  powerDefence,
  type ErrorCode,
  type Locale,
} from "@elektro/shared";
import type { BreadcrumbHandle } from "../components/app-shell/breadcrumbs";
import { PowerDefenceCanvas, type CanvasCable, type CanvasLoad } from "../components/game/power-defence-canvas";
import { NumericKeypad } from "../components/numeric-keypad/numeric-keypad";
import { localePath } from "../i18n/locale";
import { ApiError, apiFetch } from "../lib/api";
import { formatTolerance } from "../lib/practice-format";
import {
  addCable,
  addCircuit,
  autoRoute,
  cableStarts,
  circuitOf,
  emptyDesign,
  feedAt,
  hiddenReadouts,
  loadName,
  loadSavedDesign,
  preview,
  removeCable,
  removeCircuit,
  setBreaker,
  saveDesign,
  setCableOption,
  type Feed,
} from "../lib/power-defence-build";
import { requireUser } from "../lib/session";
import { useLayoutData } from "../lib/use-layout-data";
import type { Route } from "./+types/game-level";

type Cell = powerDefence.Cell;
type Level = powerDefence.PlayableLevel;

/** One level of the power-defence game, build mode (docs/POWER_DEFENCE.md §7.2, PD3). */
export async function loader({ request, params }: Route.LoaderArgs) {
  await requireUser(request, isLocale(params.locale) ? params.locale : DEFAULT_LOCALE);
  return apiFetch<{ level: Level; locked: boolean; unreviewed: boolean }>(
    request,
    `/api/game/power-defence/levels/${encodeURIComponent(params.levelId)}`,
  );
}

/**
 * Power-on (PD5): the design and the predicted number go to the API, which
 * gives the verdict; the results screen shows it with the worked calculation.
 */
export async function action({ request, params }: Route.ActionArgs) {
  const locale = isLocale(params.locale) ? params.locale : DEFAULT_LOCALE;
  const form = await request.formData();
  const prediction = Number(form.get("prediction"));
  let design: unknown;
  try {
    design = JSON.parse(String(form.get("design")));
  } catch {
    return { errorCode: ERROR_CODES.VALIDATION_FAILED as ErrorCode };
  }
  if (!Number.isFinite(prediction)) return { errorCode: ERROR_CODES.VALIDATION_FAILED as ErrorCode };
  try {
    const { runId } = await apiFetch<{ runId: string }>(request, "/api/game/runs", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ levelId: params.levelId, design, prediction }),
    });
    return redirect(localePath(locale, `game/power-defence/runs/${runId}`));
  } catch (error) {
    if (error instanceof ApiError) return { errorCode: error.body.code as ErrorCode };
    throw error;
  }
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

const NEW_CIRCUIT = "new";
const EMPTY_DESIGN = emptyDesign();
const noSubscription = () => () => {};

interface Pending {
  feed: Feed;
  route: Cell[];
}

export default function PowerDefenceLevel() {
  const { t } = useTranslation();
  const { locale } = useLayoutData();
  const { level, locked, unreviewed } = useLoaderData<typeof loader>();

  // Coming back from the results screen keeps the design: it is saved in this
  // tab's sessionStorage, read only on the client (after hydration).
  const hydrated = useSyncExternalStore(noSubscription, () => true, () => false);
  const saved = useMemo(() => (hydrated ? loadSavedDesign(window.sessionStorage, level.id) : null), [hydrated, level.id]);
  const [edited, setEdited] = useState<{ levelId: string; design: powerDefence.Design } | null>(null);
  const design = (edited?.levelId === level.id ? edited.design : saved) ?? EMPTY_DESIGN;
  const setDesign = (next: powerDefence.Design) => setEdited({ levelId: level.id, design: next });
  useEffect(() => {
    if (edited) saveDesign(window.sessionStorage, edited.levelId, edited.design);
  }, [edited]);

  const [start, setStart] = useState<Cell | null>(null);
  const [pending, setPending] = useState<Pending | null>(null);
  const [predicting, setPredicting] = useState(false);

  const result = useMemo(() => preview(level, design), [level, design]);
  const readiness = useMemo(() => powerDefence.designReadiness(level, design), [level, design]);
  const starts = useMemo(() => cableStarts(level, design), [level, design]);

  function onCellTap(cell: Cell) {
    if (pending) return;
    if (!start) {
      if (feedAt(level, design, cell)) setStart(cell);
      return;
    }
    const route = autoRoute(start, cell);
    if (!route) {
      setStart(null);
      return;
    }
    setPending({ feed: feedAt(level, design, start)!, route });
  }

  function cancel() {
    setPending(null);
    setStart(null);
  }

  function place(choice: { circuit: string; breakerOptionId: string; cableOptionId: string }) {
    if (!pending) return;
    let next = design;
    let feed: powerDefence.DesignCable["feed"];
    if (pending.feed.kind === "cable") {
      feed = { cableId: pending.feed.cableId };
    } else if (choice.circuit === NEW_CIRCUIT) {
      const added = addCircuit(next, choice.breakerOptionId);
      next = added.design;
      feed = { circuitId: added.circuitId };
    } else {
      feed = { circuitId: choice.circuit };
    }
    setDesign(addCable(next, { feed, cableOptionId: choice.cableOptionId, route: pending.route }));
    cancel();
  }

  const circuitIndex = (circuitId: string | undefined) => design.circuits.findIndex((c) => c.id === circuitId);
  const canvasCables: CanvasCable[] = design.cables.map((cable) => ({
    id: cable.id,
    route: cable.route,
    circuitIndex: Math.max(0, circuitIndex(circuitOf(design, cable.id))),
    crossSection_mm2: level.cableOptions.find((o) => o.id === cable.cableOptionId)?.crossSection_mm2 ?? 1.5,
  }));
  const canvasLoads: CanvasLoad[] = level.loads.map((load) => {
    const solved = result.solution?.loads[load.id];
    return {
      id: load.id,
      kind: load.kind,
      cell: load.cell,
      glow: solved?.energised && solved.current_A > 0 ? solved.deliveredPower_W / load.power_W : 0,
      warning: solved?.withinLimit === false,
    };
  });

  return (
    <Stack gap="md" maw={720}>
      <Stack gap={4}>
        <Title order={2}>{t(`powerDefence.levels.${level.id}.title`)}</Title>
        <Text>{t(`powerDefence.levels.${level.id}.brief`)}</Text>
        <Group gap="xs">
          {unreviewed && <Badge color="orange">{t("powerDefence.unreviewed")}</Badge>}
          {locked && <Badge color="gray">{t("powerDefence.comingSoon")}</Badge>}
        </Group>
      </Stack>

      <Alert variant="light">{t(start ? "powerDefence.build.tapEnd" : "powerDefence.build.tapStart")}</Alert>

      <PowerDefenceCanvas
        grid={level.grid}
        board={level.board}
        loads={canvasLoads}
        cables={canvasCables}
        starts={starts}
        selectedStart={start}
        pendingRoute={pending?.route ?? null}
        onCellTap={onCellTap}
        label={t("powerDefence.build.canvasLabel")}
      />
      <Text size="sm" c="dimmed">
        {t("powerDefence.build.legend", { length: formatQuantity(level.grid.cellLength_m, "m", locale) })}
      </Text>
      {start && !pending && (
        <Button variant="default" onClick={cancel}>
          {t("powerDefence.build.cancelStart")}
        </Button>
      )}

      <Readout level={level} design={design} result={result} locale={locale} />
      <PowerOn level={level} readiness={readiness} cost={result.cost} onStart={() => setPredicting(true)} />
      <DesignPanel level={level} design={design} onChange={setDesign} locale={locale} />

      <PredictSheet
        key={predicting ? "open" : "closed"}
        opened={predicting}
        level={level}
        design={design}
        locale={locale}
        onClose={() => setPredicting(false)}
      />

      <PlaceSheet
        key={pending ? pending.route.map((c) => c.join(",")).join(";") : "closed"}
        level={level}
        design={design}
        pending={pending}
        locale={locale}
        onCancel={cancel}
        onPlace={place}
      />
    </Stack>
  );
}

function breakerLabel(option: Level["breakerOptions"][number], locale: Locale) {
  return formatQuantity(option.rating_A, "A", locale);
}

function cableLabel(option: Level["cableOptions"][number], locale: Locale) {
  return formatQuantity(option.crossSection_mm2, "mm²", locale);
}

function PlaceSheet(props: {
  level: Level;
  design: powerDefence.Design;
  pending: Pending | null;
  locale: Locale;
  onCancel: () => void;
  onPlace: (choice: { circuit: string; breakerOptionId: string; cableOptionId: string }) => void;
}) {
  const { t } = useTranslation();
  const { level, design, pending, locale } = props;
  const [circuit, setCircuit] = useState(design.circuits[0]?.id ?? NEW_CIRCUIT);
  const [breakerOptionId, setBreakerOptionId] = useState(level.breakerOptions[0]!.id);
  const [cableOptionId, setCableOptionId] = useState(level.cableOptions[0]!.id);

  const steps = pending ? powerDefence.routeCells(pending.route).length - 1 : 0;
  const cable = level.cableOptions.find((o) => o.id === cableOptionId)!;
  const breaker = level.breakerOptions.find((o) => o.id === breakerOptionId)!;
  const fromBoard = pending?.feed.kind === "board";
  const newCircuit = fromBoard && circuit === NEW_CIRCUIT;
  const cost = steps * cable.costPerCell + (newCircuit ? breaker.cost : 0);

  return (
    <Drawer
      opened={pending !== null}
      onClose={props.onCancel}
      position="bottom"
      size="auto"
      title={t("powerDefence.sheet.title")}
    >
      <Stack gap="md" pb="md">
        <Text>
          {t("powerDefence.sheet.length", { length: formatQuantity(steps * level.grid.cellLength_m, "m", locale) })}
        </Text>

        {fromBoard && (
          <Stack gap={4}>
            <Text fw={500} id="pd-circuit-label">
              {t("powerDefence.sheet.circuit")}
            </Text>
            <SegmentedControl
              aria-labelledby="pd-circuit-label"
              value={circuit}
              onChange={setCircuit}
              data={[
                ...design.circuits.map((c, index) => ({ value: c.id, label: t("powerDefence.circuit", { n: index + 1 }) })),
                { value: NEW_CIRCUIT, label: t("powerDefence.sheet.newCircuit") },
              ]}
            />
          </Stack>
        )}

        {newCircuit && (
          <Stack gap={4}>
            <Text fw={500} id="pd-breaker-label">
              {t("powerDefence.sheet.breaker")}
            </Text>
            <SegmentedControl
              aria-labelledby="pd-breaker-label"
              value={breakerOptionId}
              onChange={setBreakerOptionId}
              data={level.breakerOptions.map((o) => ({ value: o.id, label: breakerLabel(o, locale) }))}
            />
            <Text size="sm" c="dimmed">
              {t("powerDefence.breakerData", {
                overload: formatQuantity(breaker.overloadTripCurrent_A, "A", locale),
                instant: formatQuantity(breaker.instantTripCurrent_A, "A", locale),
              })}
            </Text>
          </Stack>
        )}

        <Stack gap={4}>
          <Text fw={500} id="pd-cable-label">
            {t("powerDefence.sheet.cable")}
          </Text>
          <SegmentedControl
            aria-labelledby="pd-cable-label"
            value={cableOptionId}
            onChange={setCableOptionId}
            data={level.cableOptions.map((o) => ({ value: o.id, label: cableLabel(o, locale) }))}
          />
        </Stack>

        <Text>{t("powerDefence.sheet.cost", { cost })}</Text>
        <Group grow>
          <Button variant="default" onClick={props.onCancel}>
            {t("powerDefence.sheet.cancel")}
          </Button>
          <Button onClick={() => props.onPlace({ circuit, breakerOptionId, cableOptionId })}>
            {t("powerDefence.sheet.place")}
          </Button>
        </Group>
      </Stack>
    </Drawer>
  );
}

function Readout(props: {
  level: Level;
  design: powerDefence.Design;
  result: ReturnType<typeof preview>;
  locale: Locale;
}) {
  const { t } = useTranslation();
  const { level, design, result, locale } = props;
  const hidden = hiddenReadouts(level.prediction);
  const solution = result.solution;
  const amps = (value: number) => formatQuantity(value, "A", locale);
  const volts = (value: number) => formatQuantity(value, "V", locale);
  const overBudget = result.cost > level.budget;

  return (
    <Card withBorder padding="md" radius="md" data-testid="pd-readout">
      <Stack gap="sm">
        <Group justify="space-between">
          <Title order={4}>{t("powerDefence.readout.title")}</Title>
          <Badge color={overBudget ? "red" : "gray"} variant="light">
            {t("powerDefence.readout.budget", { cost: result.cost, budget: level.budget })}
          </Badge>
        </Group>

        {result.issues
          .filter((issue) => issue.code !== "over-budget")
          .map((issue, index) => (
            <Alert key={index} color="red" variant="light">
              {t(`powerDefence.issue.${issue.code}`)}
            </Alert>
          ))}

        {solution && (
          <>
            <Text>
              {t("powerDefence.readout.total", { current: hidden.totalCurrent ? "?" : amps(solution.totalCurrent_A) })}
            </Text>
            {design.circuits.map((circuit, index) => {
              const option = level.breakerOptions.find((o) => o.id === circuit.breakerOptionId)!;
              const breaker = solution.breakers[powerDefence.circuitBreakerId(circuit.id)];
              return (
                <Group key={circuit.id} justify="space-between">
                  <Text size="sm">
                    {t("powerDefence.circuit", { n: index + 1 })} · {breakerLabel(option, locale)}
                  </Text>
                  <Group gap="xs">
                    <Text size="sm">{hidden.totalCurrent ? "?" : amps(breaker?.current_A ?? 0)}</Text>
                    {breaker?.overload && <Badge color="red">{t("powerDefence.readout.overload")}</Badge>}
                  </Group>
                </Group>
              );
            })}

            <Table>
              <Table.Thead>
                <Table.Tr>
                  <Table.Th>{t("powerDefence.readout.load")}</Table.Th>
                  <Table.Th>{t("powerDefence.readout.current")}</Table.Th>
                  <Table.Th>{t("powerDefence.readout.drop")}</Table.Th>
                </Table.Tr>
              </Table.Thead>
              <Table.Tbody>
                {level.loads.map((load) => {
                  const solved = solution.loads[load.id];
                  const label = t(`powerDefence.load.${load.kind}`, loadName(level, load.id)!);
                  if (!solved) {
                    return (
                      <Table.Tr key={load.id}>
                        <Table.Td>{label}</Table.Td>
                        <Table.Td colSpan={2}>
                          <Text size="sm" c="dimmed">
                            {t("powerDefence.readout.unconnected")}
                          </Text>
                        </Table.Td>
                      </Table.Tr>
                    );
                  }
                  const dropHidden = hidden.loadDrop.includes(load.id);
                  return (
                    <Table.Tr key={load.id} data-testid={`pd-load-${load.id}`}>
                      <Table.Td>
                        {label}
                        <Text size="xs" c="dimmed">
                          {formatQuantity(load.power_W, "W", locale)}
                          {load.maxVoltageDropPercent !== undefined &&
                            ` · ${t("powerDefence.readout.limit", { limit: formatPercent(load.maxVoltageDropPercent, locale) })}`}
                        </Text>
                      </Table.Td>
                      <Table.Td>{hidden.loadCurrent.includes(load.id) ? "?" : amps(solved.current_A)}</Table.Td>
                      <Table.Td>
                        {dropHidden ? "?" : `${volts(solved.voltageDrop_V)} (${formatPercent(solved.voltageDropPercent, locale)})`}
                        {!dropHidden && solved.withinLimit === false && (
                          <Badge color="red" ml="xs">
                            {t("powerDefence.readout.overLimit")}
                          </Badge>
                        )}
                      </Table.Td>
                    </Table.Tr>
                  );
                })}
              </Table.Tbody>
            </Table>
            {(hidden.totalCurrent || hidden.loadCurrent.length > 0 || hidden.loadDrop.length > 0) && (
              <Text size="sm" c="dimmed">
                {t("powerDefence.readout.hiddenHint")}
              </Text>
            )}
          </>
        )}
      </Stack>
    </Card>
  );
}

function DesignPanel(props: {
  level: Level;
  design: powerDefence.Design;
  onChange: (design: powerDefence.Design) => void;
  locale: Locale;
}) {
  const { t } = useTranslation();
  const { level, design, onChange, locale } = props;
  if (design.circuits.length === 0) return null;

  return (
    <Card withBorder padding="md" radius="md">
      <Stack gap="md">
        <Title order={4}>{t("powerDefence.panel.title")}</Title>
        {design.circuits.map((circuit, index) => (
          <Stack key={circuit.id} gap="xs">
            <Group justify="space-between">
              <Text fw={600}>{t("powerDefence.circuit", { n: index + 1 })}</Text>
              <Button size="xs" variant="subtle" color="red" onClick={() => onChange(removeCircuit(design, circuit.id))}>
                {t("powerDefence.panel.removeCircuit")}
              </Button>
            </Group>
            <SegmentedControl
              aria-label={t("powerDefence.sheet.breaker")}
              value={circuit.breakerOptionId}
              onChange={(value) => onChange(setBreaker(design, circuit.id, value))}
              data={level.breakerOptions.map((o) => ({ value: o.id, label: breakerLabel(o, locale) }))}
            />
            {design.cables
              .filter((cable) => circuitOf(design, cable.id) === circuit.id)
              .map((cable) => (
                <Group key={cable.id} justify="space-between" wrap="wrap" gap="xs">
                  <Text size="sm">
                    {t("powerDefence.panel.cable", {
                      n: design.cables.indexOf(cable) + 1,
                      length: formatQuantity(
                        (powerDefence.routeCells(cable.route).length - 1) * level.grid.cellLength_m,
                        "m",
                        locale,
                      ),
                    })}
                  </Text>
                  <Group gap="xs" wrap="nowrap">
                    <SegmentedControl
                      aria-label={t("powerDefence.sheet.cable")}
                      value={cable.cableOptionId}
                      onChange={(value) => onChange(setCableOption(design, cable.id, value))}
                      data={level.cableOptions.map((o) => ({ value: o.id, label: cableLabel(o, locale) }))}
                    />
                    <Button size="xs" variant="subtle" color="red" onClick={() => onChange(removeCable(design, cable.id))}>
                      {t("powerDefence.panel.removeCable")}
                    </Button>
                  </Group>
                </Group>
              ))}
          </Stack>
        ))}
      </Stack>
    </Card>
  );
}

function PowerOn(props: {
  level: Level;
  readiness: powerDefence.DesignReadiness;
  cost: number;
  onStart: () => void;
}) {
  const { t } = useTranslation();
  const { level, readiness, cost } = props;
  const missing = level.loads.filter((load) => readiness.unconnectedLoadIds.includes(load.id)).length;
  const reason =
    cost > level.budget
      ? t("powerDefence.powerOn.overBudget")
      : readiness.issues.length > 0
        ? t("powerDefence.powerOn.fixIssues")
        : missing > 0
          ? t("powerDefence.powerOn.unconnected", { count: missing })
          : null;

  return (
    <Stack gap={4}>
      <Button size="lg" color="green" disabled={!readiness.ready} onClick={props.onStart} data-testid="pd-power-on">
        {t("powerDefence.powerOn.button")}
      </Button>
      <Text size="sm" c="dimmed">
        {reason ?? t("powerDefence.powerOn.ready")}
      </Text>
    </Stack>
  );
}

/** The prediction before power-on: one number on the keypad, checked by the server. */
function PredictSheet(props: {
  opened: boolean;
  level: Level;
  design: powerDefence.Design;
  locale: Locale;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const { opened, level, design, locale } = props;
  const actionData = useActionData<typeof action>();
  const navigation = useNavigation();
  const [text, setText] = useState("");
  const value = text === "" ? null : parseLocaleNumber(text, locale);
  const { prediction } = level;
  const format = powerDefence.predictionFormat(prediction.quantity);
  const tolerance = formatTolerance(format.tolerance, locale, t, format.kind);
  const name = "loadId" in prediction ? loadName(level, prediction.loadId) : null;
  const load = name ? t(`powerDefence.load.${name.kind}`, name) : "";

  return (
    <Drawer opened={opened} onClose={props.onClose} position="bottom" size="auto" title={t("powerDefence.predict.title")}>
      <Form method="post">
        <input type="hidden" name="design" value={JSON.stringify(design)} />
        <input type="hidden" name="prediction" value={value ?? ""} />
        <Stack gap="md" pb="md">
          <Text>{t(`powerDefence.predict.question.${prediction.quantity}`, { load })}</Text>
          <Text size="sm" c="dimmed">
            {t("powerDefence.predict.intro")}
          </Text>
          {actionData?.errorCode && (
            <Alert color="red" variant="light">
              {t(`error.${actionData.errorCode}`)}
            </Alert>
          )}
          <NumericKeypad
            value={text}
            onChange={setText}
            locale={locale}
            label={t("powerDefence.predict.answer")}
            unit={t(`unit.${format.unit}`)}
            description={tolerance ? t("practice.step.tolerance", { value: tolerance }) : undefined}
          />
          <Button type="submit" size="lg" color="green" disabled={value === null} loading={navigation.state !== "idle"} data-testid="pd-predict-submit">
            {t("powerDefence.predict.submit")}
          </Button>
        </Stack>
      </Form>
    </Drawer>
  );
}
