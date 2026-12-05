import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { Alert, Badge, Button, Card, Group, SegmentedControl, Stack, Table, Text, Title } from "@mantine/core";
import type { TFunction } from "i18next";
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
import { GameModal } from "../components/game/game-modal";
import { Eyebrow, GAME, GameScreen } from "../components/game/game-theme";
import { PartCardsModal } from "../components/game/part-card";
import { PartsLibrary, toolPart, type Tool } from "../components/game/parts-library";
import {
  PowerDefenceCanvas,
  type CanvasBox,
  type CanvasCable,
  type CanvasLoad,
  type CanvasZone,
} from "../components/game/power-defence-canvas";
import { NumericKeypad } from "../components/numeric-keypad/numeric-keypad";
import { localePath } from "../i18n/locale";
import { ApiError, apiFetch } from "../lib/api";
import {
  addCable,
  addCircuit,
  autoRoute,
  cableStarts,
  circuitOf,
  emptyDesign,
  hiddenReadouts,
  loadName,
  loadSavedDesign,
  placeable,
  placeBox,
  placedLoads,
  placeLoad,
  preview,
  removeAt,
  removeCable,
  removeCircuit,
  saveDesign,
  setBreaker,
  setCableOption,
  setConnector,
  type PlacedLoad,
} from "../lib/power-defence-build";
import { formatTolerance } from "../lib/practice-format";
import { requireUser } from "../lib/session";
import { useLayoutData } from "../lib/use-layout-data";
import type { Route } from "./+types/game-build";

type Cell = powerDefence.Cell;
type Design = powerDefence.Design;
type Level = powerDefence.PlayableLevel;

/**
 * One level of the power-defence game, build mode (docs/POWER_DEFENCE.md §7.2,
 * §7.4a): pick a part in the library, tap the map. Every extra step, input,
 * refusal and the prediction open in a modal.
 */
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
      { labelKey: `powerDefence.levels.${id}.title`, path: `game/power-defence/${id}` },
      { labelKey: "powerDefence.build.title" },
    ];
  },
};

const NEW_CIRCUIT = "new";
const EMPTY_DESIGN = emptyDesign();
const noSubscription = () => () => {};
const same = (a: Cell, b: Cell) => a[0] === b[0] && a[1] === b[1];
const cardsKey = (levelId: string) => `power-defence:cards:${levelId}`;

/** The modal on top of the map, if any. */
type Dialog =
  | { kind: "cable"; route: Cell[]; fromBoard: boolean; cableOptionId: string }
  | { kind: "box"; cell: Cell }
  | { kind: "notice"; code: string }
  | { kind: "predict" }
  | { kind: "cards"; partIds: string[] };

export default function PowerDefenceBuild() {
  const { t } = useTranslation();
  const { locale } = useLayoutData();
  const { level, locked, unreviewed } = useLoaderData<typeof loader>();

  // Coming back from the results screen keeps the design: it is saved in this
  // tab's sessionStorage, read only on the client (after hydration).
  const hydrated = useSyncExternalStore(noSubscription, () => true, () => false);
  const saved = useMemo(() => (hydrated ? loadSavedDesign(window.sessionStorage, level.id) : null), [hydrated, level.id]);
  const [edited, setEdited] = useState<{ levelId: string; design: Design } | null>(null);
  const design = (edited?.levelId === level.id ? edited.design : saved) ?? EMPTY_DESIGN;
  const setDesign = (next: Design) => setEdited({ levelId: level.id, design: next });
  useEffect(() => {
    if (edited) saveDesign(window.sessionStorage, edited.levelId, edited.design);
  }, [edited]);

  const [tool, setTool] = useState<Tool | null>(null);
  const [start, setStart] = useState<Cell | null>(null);
  const [dialog, setDialog] = useState<Dialog | null>(null);
  // The new parts' cards open once per tab at the start of the build (§7.4b).
  const [cardsSeen, setCardsSeen] = useState(false);
  const cardsPending =
    hydrated && !cardsSeen && level.newParts.length > 0 && window.sessionStorage.getItem(cardsKey(level.id)) === null;
  const shown: Dialog | null = dialog ?? (cardsPending ? { kind: "cards", partIds: level.newParts } : null);

  const result = useMemo(() => preview(level, design), [level, design]);
  const readiness = useMemo(() => powerDefence.designReadiness(level, design), [level, design]);
  const loads = useMemo(() => placedLoads(level, design), [level, design]);
  const notice = (code: string) => setDialog({ kind: "notice", code });

  function selectTool(next: Tool | null) {
    setTool(next);
    setStart(null);
  }

  function onCellTap(cell: Cell) {
    if (shown) return;
    if (!tool) return notice("pick-part");
    const node = powerDefence.nodeAt(level, design, cell);
    switch (tool.kind) {
      case "load": {
        const placed = placeLoad(level, design, tool.optionId, cell);
        if ("error" in placed) return notice(placed.error);
        setDesign(placed.design);
        const count = level.inventory.find((entry) => entry.optionId === tool.optionId)?.count ?? 0;
        // The last one of its kind is down: put the part back in the library.
        if (placed.design.loads.filter((load) => load.optionId === tool.optionId).length >= count) setTool(null);
        return;
      }
      case "box": {
        const blocked = placeable(level, design, cell);
        if (blocked) return notice(blocked);
        return setDialog({ kind: "box", cell });
      }
      case "connector":
        if (node.kind !== "box") return notice("connector-needs-box");
        return setDesign(setConnector(design, node.box.id, tool.connectorOptionId));
      case "breaker":
        if (node.kind !== "board") return notice("breaker-needs-board");
        if (design.circuits.length >= level.board.slots) return notice("board-full");
        return setDesign(addCircuit(design, tool.breakerOptionId).design);
      case "erase": {
        const next = removeAt(level, design, cell);
        if (!next) return notice("erase-nothing");
        return setDesign(next);
      }
      case "cable": {
        if (!start) {
          if (node.kind !== "board" && node.kind !== "box") return notice("cable-wrong-start");
          return setStart(cell);
        }
        const route = autoRoute(start, cell);
        if (!route) return setStart(null);
        if (node.kind !== "box" && node.kind !== "load") return notice("cable-wrong-end");
        if (design.cables.some((cable) => same(cable.route[cable.route.length - 1]!, cell))) return notice("already-fed");
        return setDialog({ kind: "cable", route, fromBoard: same(start, level.board.cell), cableOptionId: tool.cableOptionId });
      }
    }
  }

  function closeDialog() {
    if (shown?.kind === "cable") setStart(null);
    if (shown?.kind === "cards" && cardsPending) {
      window.sessionStorage.setItem(cardsKey(level.id), "seen");
      setCardsSeen(true);
    }
    setDialog(null);
  }

  const live = result.solution !== null;
  const canvasCables: CanvasCable[] = design.cables.map((cable) => ({
    id: cable.id,
    route: cable.route,
    live: live && circuitOf(level, design, cable.id) !== undefined,
    crossSection_mm2: level.cableOptions.find((o) => o.id === cable.cableOptionId)?.crossSection_mm2 ?? 1.5,
  }));
  const liveCells = canvasCables.filter((cable) => cable.live).map((cable) => cable.route[cable.route.length - 1]!);
  const canvasLoads: CanvasLoad[] = design.loads.map((load) => {
    const option = level.loadOptions.find((item) => item.id === load.optionId);
    const solved = result.solution?.loads[load.id];
    return {
      id: load.id,
      kind: option?.kind ?? "lamp",
      cell: load.cell,
      glow: option && solved?.energised && solved.current_A > 0 ? solved.deliveredPower_W / option.power_W : 0,
      warning: solved?.withinLimit === false,
    };
  });
  const boxIssues = new Set(
    result.issues.filter((issue) => issue.code === "box-no-connector" || issue.code === "box-ports").map((issue) => issue.id),
  );
  const canvasBoxes: CanvasBox[] = design.boxes.map((box) => ({
    id: box.id,
    cell: box.cell,
    ok: !boxIssues.has(box.id),
    live: liveCells.some((cell) => same(cell, box.cell)),
  }));
  const canvasZones: CanvasZone[] = level.zones.map((zone) => ({
    ...zone,
    covered: !readiness.uncoveredZoneIds.includes(zone.id),
  }));
  const hint = !tool ? "pickPart" : tool.kind === "cable" ? (start ? "cableEnd" : "cableStart") : tool.kind;
  const toolPartId = tool ? toolPart(level, tool) : null;
  const problems = designProblems(level, readiness, result.cost, t);

  return (
    <GameScreen testId="pd-build">
      <Stack gap="md">
        <Group justify="space-between" align="flex-start" wrap="wrap" gap="xs">
          <Stack gap={2}>
            <Eyebrow>{t("powerDefence.build.eyebrow", { tier: level.tier })}</Eyebrow>
            <Title order={2}>{t(`powerDefence.levels.${level.id}.title`)}</Title>
            <Group gap="xs">
              {unreviewed && <Badge color="orange">{t("powerDefence.unreviewed")}</Badge>}
              {locked && <Badge color="gray">{t("powerDefence.comingSoon")}</Badge>}
            </Group>
          </Stack>
          <Stack gap={2} align="flex-end">
            <Eyebrow>{t("powerDefence.build.budgetStock")}</Eyebrow>
            <Text ff="monospace" fw={700} data-testid="pd-budget" c={result.cost > level.budget ? GAME.warning : undefined}>
              {t("powerDefence.readout.budget", { cost: result.cost, budget: level.budget })} ·{" "}
              <Text span inherit c={GAME.stock}>
                {t("powerDefence.build.crates", { count: level.crates.length })}
              </Text>
            </Text>
          </Stack>
        </Group>

        <PartsLibrary level={level} design={design} locale={locale} tool={tool} onSelect={selectTool} />

        <Group
          justify="space-between"
          wrap="nowrap"
          gap="xs"
          px="sm"
          py={6}
          mih={52}
          style={{ borderRadius: 10, background: GAME.night, border: `1px solid ${GAME.line}` }}
        >
          <Text size="sm" data-testid="pd-hint">
            {t(`powerDefence.build.${hint}`)}
          </Text>
          {toolPartId && (
            <Button
              variant="subtle"
              color={GAME.select}
              size="compact-sm"
              h={44}
              style={{ flexShrink: 0 }}
              onClick={() => setDialog({ kind: "cards", partIds: [toolPartId] })}
            >
              {t("powerDefence.build.aboutPart")}
            </Button>
          )}
        </Group>

        <PowerDefenceCanvas
          grid={level.grid}
          board={{ cell: level.board.cell, slots: level.board.slots, used: design.circuits.length }}
          structures={level.structures}
          crates={level.crates}
          zones={canvasZones}
          loads={canvasLoads}
          boxes={canvasBoxes}
          cables={canvasCables}
          starts={tool?.kind === "cable" && !start ? cableStarts(level, design) : []}
          selectedStart={start}
          pendingRoute={shown?.kind === "cable" ? shown.route : null}
          onCellTap={onCellTap}
          label={t("powerDefence.build.canvasLabel")}
          labels={{ store: t("powerDefence.map.store"), light: t("powerDefence.map.light"), defend: t("powerDefence.map.defend") }}
        />
        <Text size="sm" c="dimmed">
          {t("powerDefence.build.legend", { length: formatQuantity(level.grid.cellLength_m, "m", locale) })}
        </Text>
        <Text size="sm" c="dimmed">
          {t("powerDefence.build.zones")}
        </Text>
        {start && !shown && (
          <Button variant="default" onClick={() => setStart(null)}>
            {t("powerDefence.build.cancelStart")}
          </Button>
        )}

        <Inspector problems={problems} />
        <Button
          size="lg"
          color={GAME.live}
          autoContrast
          disabled={!readiness.ready}
          onClick={() => setDialog({ kind: "predict" })}
          data-testid="pd-power-on"
        >
          {problems.length > 0
            ? t("powerDefence.powerOn.buttonIssues", { count: problems.length })
            : t("powerDefence.powerOn.button")}
        </Button>
        <Readout level={level} design={design} loads={loads} result={result} locale={locale} />
        <DesignPanel level={level} design={design} onChange={setDesign} locale={locale} />

        {shown?.kind === "cable" && (
          <CableModal
            level={level}
            design={design}
            dialog={shown}
            locale={locale}
            onCancel={closeDialog}
            onPlace={(next) => {
              setDesign(next);
              setStart(null);
              setDialog(null);
            }}
          />
        )}
        {shown?.kind === "box" && (
          <BoxModal
            level={level}
            onCancel={closeDialog}
            onPlace={(connectorOptionId) => {
              const placed = placeBox(level, design, shown.cell, connectorOptionId);
              if ("error" in placed) return notice(placed.error);
              setDesign(placed.design);
              setDialog(null);
            }}
          />
        )}
        <GameModal opened={shown?.kind === "notice"} onClose={closeDialog} title={t("powerDefence.notice.title")} testId="pd-notice">
          <Stack gap="md">
            <Text>{shown?.kind === "notice" ? t(`powerDefence.notice.${shown.code}`) : ""}</Text>
            <Button color={GAME.select} autoContrast onClick={closeDialog}>
              {t("powerDefence.notice.ok")}
            </Button>
          </Stack>
        </GameModal>
        <PartCardsModal
          key={shown?.kind === "cards" ? shown.partIds.join() : "none"}
          opened={shown?.kind === "cards"}
          level={level}
          partIds={shown?.kind === "cards" ? shown.partIds : []}
          locale={locale}
          onClose={closeDialog}
        />
        <PredictModal
          opened={shown?.kind === "predict"}
          level={level}
          design={design}
          loads={loads}
          locale={locale}
          onClose={closeDialog}
        />
      </Stack>
    </GameScreen>
  );
}

/** Everything that keeps power-on locked, in the order the player fixes it. */
function designProblems(level: Level, readiness: powerDefence.DesignReadiness, cost: number, t: TFunction): string[] {
  const issueCodes = [...new Set(readiness.issues.map((issue) => issue.code))].filter((code) => code !== "over-budget");
  const missing = readiness.missingInventory.reduce((sum, entry) => sum + entry.missing, 0);
  return [
    ...(missing > 0 ? [t("powerDefence.powerOn.missing", { count: missing })] : []),
    ...(readiness.uncoveredZoneIds.length > 0
      ? [t("powerDefence.powerOn.zones", { count: readiness.uncoveredZoneIds.length })]
      : []),
    ...(readiness.unconnectedLoadIds.length > 0 && missing === 0
      ? [t("powerDefence.powerOn.unconnected", { count: readiness.unconnectedLoadIds.length })]
      : []),
    ...issueCodes.map((code) => t(`powerDefence.issue.${code}`)),
    ...(cost > level.budget ? [t("powerDefence.powerOn.overBudget")] : []),
  ];
}

/** The inspector (§7.4b): the design errors that keep power-on locked. */
function Inspector({ problems }: { problems: string[] }) {
  const { t } = useTranslation();
  return (
    <Stack
      gap={6}
      p="sm"
      style={{ borderRadius: 12, background: GAME.ground, border: `1px solid ${GAME.line}` }}
      data-testid="pd-inspector"
    >
      <Eyebrow color={problems.length > 0 ? GAME.warning : GAME.live}>{t("powerDefence.inspector.title")}</Eyebrow>
      {problems.length === 0 ? (
        <Text size="sm" data-testid="pd-power-on-status">
          {t("powerDefence.powerOn.ready")}
        </Text>
      ) : (
        <Stack gap={4} component="ul" style={{ listStyle: "none", margin: 0, padding: 0 }} data-testid="pd-power-on-status">
          {problems.map((problem) => (
            <Text key={problem} component="li" size="sm">
              <Text span c={GAME.warning} aria-hidden="true">
                •{" "}
              </Text>
              {problem}
            </Text>
          ))}
        </Stack>
      )}
    </Stack>
  );
}

function breakerLabel(option: Level["breakerOptions"][number], locale: Locale) {
  return formatQuantity(option.rating_A, "A", locale);
}

function cableLabel(option: Level["cableOptions"][number], locale: Locale) {
  return formatQuantity(option.crossSection_mm2, "mm²", locale);
}

/** After laying a cable: circuit (from the board), cross-section, length and price. */
function CableModal(props: {
  level: Level;
  design: Design;
  dialog: Extract<Dialog, { kind: "cable" }>;
  locale: Locale;
  onCancel: () => void;
  onPlace: (design: Design) => void;
}) {
  const { t } = useTranslation();
  const { level, design, dialog, locale } = props;
  const boardFull = design.circuits.length >= level.board.slots;
  const [circuit, setCircuit] = useState(design.circuits[0]?.id ?? NEW_CIRCUIT);
  const [breakerOptionId, setBreakerOptionId] = useState(level.breakerOptions[0]!.id);
  const [cableOptionId, setCableOptionId] = useState(dialog.cableOptionId);

  const steps = powerDefence.routeSteps(dialog.route);
  const cable = level.cableOptions.find((o) => o.id === cableOptionId)!;
  const breaker = level.breakerOptions.find((o) => o.id === breakerOptionId)!;
  const newCircuit = dialog.fromBoard && circuit === NEW_CIRCUIT;
  const cost = steps * cable.costPerCell + (newCircuit ? breaker.cost : 0);

  function place() {
    let next = design;
    let circuitId: string | undefined;
    if (dialog.fromBoard) {
      if (newCircuit) {
        const added = addCircuit(next, breakerOptionId);
        next = added.design;
        circuitId = added.circuitId;
      } else {
        circuitId = circuit;
      }
    }
    props.onPlace(addCable(next, { cableOptionId, route: dialog.route, ...(circuitId && { circuitId }) }));
  }

  return (
    <GameModal opened onClose={props.onCancel} title={t("powerDefence.cableModal.title")} testId="pd-cable-modal">
      <Stack gap="md">
        <Text>
          {t("powerDefence.cableModal.length", { length: formatQuantity(steps * level.grid.cellLength_m, "m", locale) })}
        </Text>

        {dialog.fromBoard ? (
          <Stack gap={4}>
            <Text fw={500} id="pd-circuit-label">
              {t("powerDefence.cableModal.circuit")}
            </Text>
            <SegmentedControl
              aria-labelledby="pd-circuit-label"
              value={circuit}
              onChange={setCircuit}
              data={[
                ...design.circuits.map((c, index) => ({ value: c.id, label: t("powerDefence.circuit", { n: index + 1 }) })),
                ...(boardFull ? [] : [{ value: NEW_CIRCUIT, label: t("powerDefence.cableModal.newCircuit") }]),
              ]}
            />
          </Stack>
        ) : (
          <Text size="sm" c="dimmed">
            {t("powerDefence.cableModal.fromBox")}
          </Text>
        )}

        {newCircuit && (
          <Stack gap={4}>
            <Text fw={500} id="pd-breaker-label">
              {t("powerDefence.cableModal.breaker")}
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
            {t("powerDefence.cableModal.cable")}
          </Text>
          <SegmentedControl
            aria-labelledby="pd-cable-label"
            value={cableOptionId}
            onChange={setCableOptionId}
            data={level.cableOptions.map((o) => ({ value: o.id, label: cableLabel(o, locale) }))}
          />
        </Stack>

        <Text>{t("powerDefence.cableModal.cost", { cost })}</Text>
        <Group grow>
          <Button variant="default" onClick={props.onCancel}>
            {t("powerDefence.cableModal.cancel")}
          </Button>
          <Button color={GAME.select} autoContrast onClick={place} data-testid="pd-cable-place">
            {t("powerDefence.cableModal.place")}
          </Button>
        </Group>
      </Stack>
    </GameModal>
  );
}

/** Placing a junction box: which connectors go in (3 pieces: L, N, PE). */
function BoxModal(props: { level: Level; onCancel: () => void; onPlace: (connectorOptionId: string) => void }) {
  const { t } = useTranslation();
  const { level } = props;
  const [connectorOptionId, setConnectorOptionId] = useState(level.connectorOptions[0]!.id);
  const connector = level.connectorOptions.find((o) => o.id === connectorOptionId)!;
  const cost = level.junctionBox.cost + powerDefence.CONDUCTORS_PER_CABLE * connector.cost;

  return (
    <GameModal opened onClose={props.onCancel} title={t("powerDefence.boxModal.title")} testId="pd-box-modal">
      <Stack gap="md">
        <Text size="sm">{t("powerDefence.boxModal.explain")}</Text>
        <Stack gap={4}>
          <Text fw={500} id="pd-connector-label">
            {t("powerDefence.boxModal.connector")}
          </Text>
          <SegmentedControl
            aria-labelledby="pd-connector-label"
            value={connectorOptionId}
            onChange={setConnectorOptionId}
            data={level.connectorOptions.map((o) => ({ value: o.id, label: t("powerDefence.boxModal.ports", { ports: o.ports }) }))}
          />
        </Stack>
        <Text>{t("powerDefence.boxModal.cost", { cost })}</Text>
        <Group grow>
          <Button variant="default" onClick={props.onCancel}>
            {t("powerDefence.boxModal.cancel")}
          </Button>
          <Button color={GAME.select} autoContrast onClick={() => props.onPlace(connectorOptionId)} data-testid="pd-box-place">
            {t("powerDefence.boxModal.place")}
          </Button>
        </Group>
      </Stack>
    </GameModal>
  );
}

function Readout(props: {
  level: Level;
  design: Design;
  loads: PlacedLoad[];
  result: ReturnType<typeof preview>;
  locale: Locale;
}) {
  const { t } = useTranslation();
  const { level, design, loads, result, locale } = props;
  const hidden = hiddenReadouts(level, design);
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
          </>
        )}

        {design.loads.length === 0 ? (
          <Text size="sm" c="dimmed">
            {t("powerDefence.readout.nothingPlaced")}
          </Text>
        ) : (
          <Table>
            <Table.Thead>
              <Table.Tr>
                <Table.Th>{t("powerDefence.readout.load")}</Table.Th>
                <Table.Th>{t("powerDefence.readout.current")}</Table.Th>
                <Table.Th>{t("powerDefence.readout.drop")}</Table.Th>
              </Table.Tr>
            </Table.Thead>
            <Table.Tbody>
              {design.loads.map((load) => {
                const option = level.loadOptions.find((o) => o.id === load.optionId);
                const name = loadName(loads, load.id);
                const label = name ? t(`powerDefence.load.${name.kind}`, name) : load.id;
                const solved =
                  solution && !result.unconnectedLoadIds.includes(load.id) ? solution.loads[load.id] : undefined;
                if (!solved || !option) {
                  return (
                    <Table.Tr key={load.id} data-testid={`pd-load-${load.id}`}>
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
                        {formatQuantity(option.power_W, "W", locale)}
                        {option.maxVoltageDropPercent !== undefined &&
                          ` · ${t("powerDefence.readout.limit", { limit: formatPercent(option.maxVoltageDropPercent, locale) })}`}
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
        )}
        {solution && (hidden.totalCurrent || hidden.loadCurrent.length > 0 || hidden.loadDrop.length > 0) && (
          <Text size="sm" c="dimmed">
            {t("powerDefence.readout.hiddenHint")}
          </Text>
        )}
      </Stack>
    </Card>
  );
}

function DesignPanel(props: { level: Level; design: Design; onChange: (design: Design) => void; locale: Locale }) {
  const { t } = useTranslation();
  const { level, design, onChange, locale } = props;
  if (design.circuits.length === 0 && design.cables.length === 0) return null;

  const cableRow = (cable: powerDefence.DesignCable) => (
    <Group key={cable.id} justify="space-between" wrap="wrap" gap="xs" data-testid={`pd-cable-${cable.id}`}>
      <Text size="sm">
        {t("powerDefence.panel.cable", {
          n: design.cables.indexOf(cable) + 1,
          length: formatQuantity(powerDefence.cableLength(level, cable), "m", locale),
        })}
      </Text>
      <Group gap="xs" wrap="nowrap">
        <SegmentedControl
          aria-label={t("powerDefence.cableModal.cable")}
          value={cable.cableOptionId}
          onChange={(value) => onChange(setCableOption(design, cable.id, value))}
          data={level.cableOptions.map((o) => ({ value: o.id, label: cableLabel(o, locale) }))}
        />
        <Button size="xs" variant="subtle" color="red" onClick={() => onChange(removeCable(design, cable.id))}>
          {t("powerDefence.panel.removeCable")}
        </Button>
      </Group>
    </Group>
  );
  const unfed = design.cables.filter((cable) => circuitOf(level, design, cable.id) === undefined);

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
              aria-label={t("powerDefence.cableModal.breaker")}
              value={circuit.breakerOptionId}
              onChange={(value) => onChange(setBreaker(design, circuit.id, value))}
              data={level.breakerOptions.map((o) => ({ value: o.id, label: breakerLabel(o, locale) }))}
            />
            {design.cables.filter((cable) => circuitOf(level, design, cable.id) === circuit.id).map(cableRow)}
          </Stack>
        ))}
        {unfed.length > 0 && (
          <Stack gap="xs">
            <Text fw={600}>{t("powerDefence.panel.unfed")}</Text>
            {unfed.map(cableRow)}
          </Stack>
        )}
      </Stack>
    </Card>
  );
}

/** The prediction before power-on: one number on the keypad, checked by the server. */
function PredictModal(props: {
  opened: boolean;
  level: Level;
  design: Design;
  loads: PlacedLoad[];
  locale: Locale;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const { opened, level, design, loads, locale } = props;
  const actionData = useActionData<typeof action>();
  const navigation = useNavigation();
  const [text, setText] = useState("");
  const value = text === "" ? null : parseLocaleNumber(text, locale);
  const { prediction } = level;
  const format = powerDefence.predictionFormat(prediction.quantity);
  const tolerance = formatTolerance(format.tolerance, locale, t, format.kind);
  const loadId = powerDefence.predictionLoadId(level, design);
  const name = loadId ? loadName(loads, loadId) : null;
  const load = name ? t(`powerDefence.load.${name.kind}`, name) : "";

  return (
    <GameModal opened={opened} onClose={props.onClose} title={t("powerDefence.predict.title")} testId="pd-predict-modal">
      <Form method="post">
        <input type="hidden" name="design" value={JSON.stringify(design)} />
        <input type="hidden" name="prediction" value={value ?? ""} />
        <Stack gap="md">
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
          <Button
            type="submit"
            size="lg"
            color={GAME.live}
            autoContrast
            disabled={value === null}
            loading={navigation.state !== "idle"}
            data-testid="pd-predict-submit"
          >
            {t("powerDefence.predict.submit")}
          </Button>
        </Stack>
      </Form>
    </GameModal>
  );
}
