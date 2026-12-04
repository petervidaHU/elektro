import { useMemo, useState } from "react";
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
import { useLoaderData } from "react-router";
import {
  DEFAULT_LOCALE,
  formatPercent,
  formatQuantity,
  isLocale,
  powerDefence,
  type Locale,
} from "@elektro/shared";
import type { BreadcrumbHandle } from "../components/app-shell/breadcrumbs";
import { PowerDefenceCanvas, type CanvasCable, type CanvasLoad } from "../components/game/power-defence-canvas";
import { apiFetch } from "../lib/api";
import {
  addCable,
  addCircuit,
  autoRoute,
  cableStarts,
  circuitOf,
  emptyDesign,
  feedAt,
  hiddenReadouts,
  preview,
  removeCable,
  removeCircuit,
  setBreaker,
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

interface Pending {
  feed: Feed;
  route: Cell[];
}

export default function PowerDefenceLevel() {
  const { t } = useTranslation();
  const { locale } = useLayoutData();
  const { level, locked, unreviewed } = useLoaderData<typeof loader>();

  const [design, setDesign] = useState<powerDefence.Design>(emptyDesign);
  const [start, setStart] = useState<Cell | null>(null);
  const [pending, setPending] = useState<Pending | null>(null);

  const result = useMemo(() => preview(level, design), [level, design]);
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
      <DesignPanel level={level} design={design} onChange={setDesign} locale={locale} />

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
                  const label = t(`powerDefence.load.${load.kind}`, {
                    n: level.loads.filter((l) => l.kind === load.kind).indexOf(load) + 1,
                  });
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
