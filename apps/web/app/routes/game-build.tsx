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
  powerDefence,
  type ErrorCode,
  type Locale,
} from "@elektro/shared";
import type { BreadcrumbHandle } from "../components/app-shell/breadcrumbs";
import { BranchModal, CellInfoModal, RemoveModal } from "../components/game/cell-modals";
import { GameModal } from "../components/game/game-modal";
import { Eyebrow, GAME, GameScreen } from "../components/game/game-theme";
import { PartCardsModal } from "../components/game/part-card";
import { PartsLibrary, toolPart, type Tool } from "../components/game/parts-library";
import { WiringModal } from "../components/game/wiring-modal";
import {
  PowerDefenceCanvas,
  type CanvasBox,
  type CanvasCable,
  type CanvasLoad,
} from "../components/game/power-defence-canvas";
import { localePath } from "../i18n/locale";
import { ApiError, apiFetch } from "../lib/api";
import {
  addCable,
  addCircuit,
  autoRoute,
  cableStarts,
  circuitOf,
  contentAt,
  destroyAt,
  emptyDesign,
  insertBox,
  isStrongLoad,
  loadName,
  loadSavedDesign,
  MAP_MODES,
  placeBox,
  placedLoads,
  placeLoad,
  preview,
  relayCable,
  removeCable,
  removeCircuit,
  saveDesign,
  setBreaker,
  setCableOption,
  type MapMode,
  type PlacedLoad,
} from "../lib/power-defence-build";
import { campaignDesignKey, type CampaignResponse } from "../lib/power-defence-campaign";
import { requireUser } from "../lib/session";
import { useLayoutData } from "../lib/use-layout-data";
import type { Route } from "./+types/game-build";

type Cell = powerDefence.Cell;
type Design = powerDefence.Design;
type Level = powerDefence.PlayableLevel;

/**
 * One level of the power-defence game, build mode (docs/POWER_DEFENCE.md §7.2,
 * §7.4a). A tap on the map investigates, builds or destroys, as the mode says
 * (Q45); in build mode the part comes from the library. Every extra step,
 * input, and refusal opens in a modal.
 */
export async function loader({ request, params }: Route.LoaderArgs) {
  const locale = isLocale(params.locale) ? params.locale : DEFAULT_LOCALE;
  await requireUser(request, locale);
  const data = await apiFetch<{ level: Level; locked: boolean; unreviewed: boolean }>(
    request,
    `/api/game/power-defence/levels/${encodeURIComponent(params.levelId)}`,
  );
  // A campaign day (§7.4c): the server's morning (wallet, owned design, crates left).
  const campaignId = new URL(request.url).searchParams.get("campaign");
  if (!campaignId) return { ...data, campaign: null };
  const briefing = localePath(locale, `game/power-defence/${params.levelId}`);
  let campaign: CampaignResponse;
  try {
    campaign = await apiFetch<CampaignResponse>(request, `/api/game/campaigns/${encodeURIComponent(campaignId)}`);
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) throw redirect(briefing);
    throw error;
  }
  if (campaign.campaign.status !== "active" || campaign.campaign.levelId !== data.level.id) throw redirect(briefing);
  return { ...data, campaign: { ...campaign.campaign, owned: campaign.day.owned, crates: campaign.day.crates } };
}

/**
 * Power-on: the design goes to the API, which stores the run (on a campaign
 * day: paid from the campaign's wallet); then the night (PD4), or the results
 * when the level has none.
 */
export async function action({ request, params }: Route.ActionArgs) {
  const locale = isLocale(params.locale) ? params.locale : DEFAULT_LOCALE;
  const form = await request.formData();
  let design: unknown;
  try {
    design = JSON.parse(String(form.get("design")));
  } catch {
    return { errorCode: ERROR_CODES.VALIDATION_FAILED as ErrorCode };
  }
  const campaignId = form.get("campaignId");
  try {
    const { runId, night } = await apiFetch<{ runId: string; night: boolean }>(request, "/api/game/runs", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ levelId: params.levelId, design, ...(typeof campaignId === "string" && campaignId && { campaignId }) }),
    });
    return redirect(localePath(locale, `game/power-defence/runs/${runId}${night ? "/night" : ""}`));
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
  | { kind: "wiring"; boxId: string }
  | { kind: "info"; cell: Cell }
  | { kind: "remove"; cell: Cell }
  | { kind: "branch"; cell: Cell }
  | { kind: "notice"; code: string }
  | { kind: "cards"; partIds: string[] };

export default function PowerDefenceBuild() {
  const { t } = useTranslation();
  const { locale } = useLayoutData();
  const { level: fileLevel, locked, unreviewed, campaign } = useLoaderData<typeof loader>();
  const actionData = useActionData<typeof action>();
  const navigation = useNavigation();
  // On a campaign day the yard has the crates the nights before left.
  const level = useMemo(() => (campaign ? { ...fileLevel, crates: campaign.crates } : fileLevel), [fileLevel, campaign]);

  // Coming back from the results screen keeps the design: it is saved in this
  // tab's sessionStorage, read only on the client (after hydration). A
  // campaign day starts from the design owned (switched on last night).
  const storageKey = campaign ? campaignDesignKey(campaign) : level.id;
  const hydrated = useSyncExternalStore(noSubscription, () => true, () => false);
  const saved = useMemo(() => (hydrated ? loadSavedDesign(window.sessionStorage, storageKey) : null), [hydrated, storageKey]);
  const [edited, setEdited] = useState<{ key: string; design: Design } | null>(null);
  const design = (edited?.key === storageKey ? edited.design : saved) ?? campaign?.owned ?? EMPTY_DESIGN;
  const setDesign = (next: Design) => setEdited({ key: storageKey, design: next });
  useEffect(() => {
    if (edited) saveDesign(window.sessionStorage, edited.key, edited.design);
  }, [edited]);

  const [mode, setMode] = useState<MapMode>("investigate");
  const [tool, setTool] = useState<Tool | null>(null);
  const [start, setStart] = useState<Cell | null>(null);
  // A cable being branched off another (Q46): the box shows at once, but it
  // joins the design only when the branch is laid.
  const [branch, setBranch] = useState<{ cableId: string; cell: Cell } | null>(null);
  const [dialog, setDialog] = useState<Dialog | null>(null);
  // The new parts' cards open once per tab at the start of the build (§7.4b).
  const [cardsSeen, setCardsSeen] = useState(false);
  const cardsPending =
    hydrated && !cardsSeen && level.newParts.length > 0 && window.sessionStorage.getItem(cardsKey(level.id)) === null;
  const shown: Dialog | null = dialog ?? (cardsPending ? { kind: "cards", partIds: level.newParts } : null);

  const result = useMemo(() => preview(level, design), [level, design]);
  const readiness = useMemo(() => powerDefence.designReadiness(level, design), [level, design]);
  // A campaign day is paid from the wallet, for the new parts only (§7.4c).
  const day = useMemo(
    () =>
      campaign
        ? {
            cost: powerDefence.dayCost(level, level.economy, campaign, design),
            damaged: powerDefence.damagedCableIssues(campaign, design).map((issue) => issue.id),
          }
        : null,
    [level, campaign, design],
  );
  const overWallet = campaign && day ? day.cost.net > campaign.wallet : false;
  const ready = campaign
    ? readiness.issues.every((issue) => issue.code === "over-budget") &&
      readiness.unconnectedLoadIds.length === 0 &&
      !readiness.noLoads &&
      !overWallet &&
      day!.damaged.length === 0
    : readiness.ready;
  const loads = useMemo(() => placedLoads(level, design), [level, design]);
  const notice = (code: string) => setDialog({ kind: "notice", code });
  const inserted = branch ? insertBox(level, design, branch.cableId, branch.cell) : null;
  const draft = inserted && "design" in inserted ? inserted.design : design;

  function clearStart() {
    setStart(null);
    setBranch(null);
  }

  function selectTool(next: Tool | null) {
    setTool(next);
    clearStart();
  }

  function selectMode(next: MapMode) {
    setMode(next);
    clearStart();
  }

  /** A box in the cable: placed for good with the box tool, a pending start with the cable tool. */
  function branchOff(cableId: string, cell: Cell) {
    const next = insertBox(level, design, cableId, cell);
    if ("error" in next) return notice(next.error);
    setDialog(null);
    if (tool?.kind !== "cable") return setDesign(next.design);
    setBranch({ cableId, cell });
    setStart(cell);
  }

  function onCellTap(cell: Cell) {
    if (shown) return;
    if (mode === "investigate") {
      const content = contentAt(level, design, cell);
      if (!content) return;
      return setDialog(content.kind === "box" ? { kind: "wiring", boxId: content.boxId } : { kind: "info", cell });
    }
    if (mode === "destroy") {
      const outcome = destroyAt(level, design, cell);
      if (!outcome) return;
      return "choose" in outcome ? setDialog({ kind: "remove", cell }) : setDesign(outcome.design);
    }
    const node = powerDefence.nodeAt(level, design, cell);
    // A tap on a junction box opens its wiring, unless a cable is being laid.
    if (node.kind === "box" && (!tool || tool.kind === "box")) return setDialog({ kind: "wiring", boxId: node.box.id });
    // No part picked: the hint above the map says to pick one.
    if (!tool) return;
    const content = contentAt(level, design, cell);
    if (content?.kind === "cables" && (tool.kind === "box" || (tool.kind === "cable" && !start))) {
      const [cableId, ...others] = content.cableIds;
      return others.length > 0 ? setDialog({ kind: "branch", cell }) : branchOff(cableId!, cell);
    }
    switch (tool.kind) {
      case "load": {
        const placed = placeLoad(level, design, tool.optionId, cell);
        if ("error" in placed) return notice(placed.error);
        return setDesign(placed.design);
      }
      case "box": {
        const placed = placeBox(level, design, cell);
        if ("error" in placed) return notice(placed.error);
        return setDesign(placed.design);
      }
      case "breaker":
        if (node.kind !== "board") return notice("breaker-needs-board");
        if (design.circuits.length >= level.board.slots) return notice("board-full");
        return setDesign(addCircuit(design, tool.breakerOptionId).design);
      case "cable": {
        if (!start) {
          if (node.kind !== "board" && node.kind !== "box") return notice("cable-wrong-start");
          return setStart(cell);
        }
        const route = autoRoute(start, cell);
        if (!route) return clearStart();
        if (node.kind !== "box" && node.kind !== "load") {
          return notice(content?.kind === "cables" ? "cable-onto-cable" : "cable-wrong-end");
        }
        if (draft.cables.some((cable) => same(cable.route[cable.route.length - 1]!, cell))) return notice("already-fed");
        return setDialog({ kind: "cable", route, fromBoard: same(start, level.board.cell), cableOptionId: tool.cableOptionId });
      }
    }
  }

  function closeDialog() {
    if (shown?.kind === "cable") clearStart();
    if (shown?.kind === "cards" && cardsPending) {
      window.sessionStorage.setItem(cardsKey(level.id), "seen");
      setCardsSeen(true);
    }
    setDialog(null);
  }

  const live = result.solution !== null;
  const canvasCables: CanvasCable[] = draft.cables.map((cable) => ({
    id: cable.id,
    route: cable.route,
    damaged: day?.damaged.includes(cable.id) ?? false,
    live: live && circuitOf(level, draft, cable.id) !== undefined,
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
      // Lit only where the box wiring gives the load a circuit.
      glow:
        option && solved?.energised && solved.current_A > 0 && result.fedLoadIds.includes(load.id)
          ? solved.deliveredPower_W / option.power_W
          : 0,
      warning: solved?.withinLimit === false,
      strong: isStrongLoad(level, load.optionId),
    };
  });
  const staleBoxes = new Set(result.issues.filter((issue) => issue.code === "wire-invalid").map((issue) => issue.id));
  const canvasBoxes: CanvasBox[] = draft.boxes.map((box) => ({
    id: box.id,
    cell: box.cell,
    // An empty box is unfinished: it is drawn as not ready until something is wired in it.
    ok: box.connectors.length > 0 && !staleBoxes.has(box.id),
    live: liveCells.some((cell) => same(cell, box.cell)),
  }));
  const buildHint = !tool ? "pickPart" : tool.kind === "cable" ? (start ? "cableEnd" : "cableStart") : tool.kind;
  const hint = mode === "build" ? buildHint : mode;
  const toolPartId = mode === "build" && tool ? toolPart(level, tool) : null;
  const tapped =
    shown?.kind === "info" || shown?.kind === "remove" || shown?.kind === "branch"
      ? contentAt(level, design, shown.cell)
      : null;
  const problems = designProblems(level, readiness, result.cost, t, campaign && day ? { overWallet } : null);
  const cableNo = (cableId: string) => design.cables.findIndex((cable) => cable.id === cableId) + 1;

  return (
    <GameScreen testId="pd-build">
      <Stack gap="md">
        <Group justify="space-between" align="flex-start" wrap="wrap" gap="xs">
          <Stack gap={2}>
            <Eyebrow>
              {campaign
                ? t("powerDefence.build.campaignEyebrow", { tier: level.tier, night: campaign.night + 1, count: campaign.nightCount })
                : t("powerDefence.build.eyebrow", { tier: level.tier })}
            </Eyebrow>
            <Title order={2}>{t(`powerDefence.levels.${level.id}.title`)}</Title>
            <Group gap="xs">
              {unreviewed && <Badge color="orange">{t("powerDefence.unreviewed")}</Badge>}
              {locked && <Badge color="gray">{t("powerDefence.comingSoon")}</Badge>}
            </Group>
          </Stack>
          {campaign && day ? (
            <Stack gap={2} align="flex-end">
              <Eyebrow>{t("powerDefence.build.walletStock")}</Eyebrow>
              <Text ff="monospace" fw={700} data-testid="pd-wallet" c={overWallet ? GAME.warning : undefined}>
                {t("powerDefence.build.wallet", { wallet: campaign.wallet })} ·{" "}
                <Text span inherit c={GAME.stock}>
                  {t("powerDefence.build.crates", { count: level.crates.length })}
                </Text>
              </Text>
              <Text size="sm" ff="monospace" data-testid="pd-today">
                {t("powerDefence.build.today", { spent: day.cost.spent, refund: day.cost.refund, left: campaign.wallet - day.cost.net })}
              </Text>
            </Stack>
          ) : (
            <Stack gap={2} align="flex-end">
              <Eyebrow>{t("powerDefence.build.budgetStock")}</Eyebrow>
              <Text ff="monospace" fw={700} data-testid="pd-budget" c={result.cost > level.economy.startBudget ? GAME.warning : undefined}>
                {t("powerDefence.readout.budget", { cost: result.cost, budget: level.economy.startBudget })} ·{" "}
                <Text span inherit c={GAME.stock}>
                  {t("powerDefence.build.crates", { count: level.crates.length })}
                </Text>
              </Text>
            </Stack>
          )}
        </Group>

        <ModeSwitch mode={mode} onSelect={selectMode} />
        {mode === "build" && (
          <PartsLibrary level={level} design={design} locale={locale} tool={tool} onSelect={selectTool} />
        )}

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
          loads={canvasLoads}
          boxes={canvasBoxes}
          cables={canvasCables}
          starts={mode === "build" && tool?.kind === "cable" && !start ? cableStarts(level, design) : []}
          selectedStart={start}
          pendingRoute={shown?.kind === "cable" ? shown.route : null}
          onCellTap={onCellTap}
          label={t("powerDefence.build.canvasLabel")}
          labels={{ store: t("powerDefence.map.store") }}
        />
        <Text size="sm" c="dimmed">
          {t("powerDefence.build.legend", { length: formatQuantity(level.grid.cellLength_m, "m", locale) })}
        </Text>
        {start && !shown && (
          <Button variant="default" onClick={clearStart}>
            {t("powerDefence.build.cancelStart")}
          </Button>
        )}

        <Inspector
          problems={problems}
          damaged={(day?.damaged ?? []).map((cableId) => ({ cableId, n: cableNo(cableId) }))}
          onRelay={(cableId) =>
            campaign && setDesign(relayCable(design, cableId, [...campaign.owned.cables.map((cable) => cable.id), ...campaign.damagedCableIds]))
          }
        />
        {actionData?.errorCode && (
          <Alert color="red" variant="light">
            {t(`error.${actionData.errorCode}`)}
          </Alert>
        )}
        <Form method="post">
          <input type="hidden" name="design" value={JSON.stringify(design)} />
          {campaign && <input type="hidden" name="campaignId" value={campaign.id} />}
          <Button
            type="submit"
            fullWidth
            size="lg"
            color={GAME.live}
            autoContrast
            disabled={!ready}
            loading={navigation.state !== "idle"}
            data-testid="pd-power-on"
          >
            {problems.length + (day?.damaged.length ?? 0) > 0
              ? t("powerDefence.powerOn.buttonIssues", { count: problems.length + (day?.damaged.length ?? 0) })
              : t("powerDefence.powerOn.button")}
          </Button>
        </Form>
        <Readout
          level={level}
          design={design}
          loads={loads}
          result={result}
          locale={locale}
          wallet={campaign && day ? { net: day.cost.net, wallet: campaign.wallet } : null}
        />
        <DesignPanel level={level} design={design} onChange={setDesign} locale={locale} />

        {shown?.kind === "cable" && (
          <CableModal
            level={level}
            design={draft}
            boxCost={branch ? level.junctionBox.cost : 0}
            dialog={shown}
            locale={locale}
            onCancel={closeDialog}
            onPlace={(next) => {
              setDesign(next);
              clearStart();
              setDialog(null);
            }}
          />
        )}
        {shown?.kind === "wiring" && (
          <WiringModal design={design} boxId={shown.boxId} loads={loads} onChange={setDesign} onClose={closeDialog} />
        )}
        {shown?.kind === "info" && tapped && tapped.kind !== "box" && (
          <CellInfoModal
            level={level}
            design={design}
            content={tapped}
            loads={loads}
            result={result}
            locale={locale}
            onAbout={(partId) => setDialog({ kind: "cards", partIds: [partId] })}
            onClose={closeDialog}
          />
        )}
        {shown?.kind === "remove" && (tapped?.kind === "board" || tapped?.kind === "cables") && (
          <RemoveModal
            level={level}
            design={design}
            content={tapped}
            locale={locale}
            onRemove={(next) => {
              setDesign(next);
              setDialog(null);
            }}
            onClose={closeDialog}
          />
        )}
        {shown?.kind === "branch" && tapped?.kind === "cables" && (
          <BranchModal
            level={level}
            design={design}
            content={tapped}
            loads={loads}
            locale={locale}
            onChoose={(cableId) => branchOff(cableId, shown.cell)}
            onClose={closeDialog}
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
      </Stack>
    </GameScreen>
  );
}

/** Investigate, build or destroy: what a tap on the map does. */
function ModeSwitch({ mode, onSelect }: { mode: MapMode; onSelect: (mode: MapMode) => void }) {
  const { t } = useTranslation();
  return (
    <Group grow gap={6} wrap="nowrap" role="group" aria-label={t("powerDefence.mode.label")}>
      {MAP_MODES.map((item) => (
        <Button
          key={item}
          h={44}
          px={4}
          variant={item === mode ? "filled" : "default"}
          color={item !== mode ? undefined : item === "destroy" ? GAME.warning : GAME.select}
          autoContrast
          aria-pressed={item === mode}
          onClick={() => onSelect(item)}
          data-testid={`pd-mode-${item}`}
        >
          {t(`powerDefence.mode.${item}`)}
        </Button>
      ))}
    </Group>
  );
}

/** Everything that keeps power-on locked, in the order the player fixes it. */
function designProblems(
  level: Level,
  readiness: powerDefence.DesignReadiness,
  cost: number,
  t: TFunction,
  campaign: { overWallet: boolean } | null,
): string[] {
  const issueCodes = [...new Set(readiness.issues.map((issue) => issue.code))].filter((code) => code !== "over-budget");
  return [
    ...(readiness.noLoads ? [t("powerDefence.powerOn.noLoads")] : []),
    ...(readiness.unconnectedLoadIds.length > 0
      ? [t("powerDefence.powerOn.unconnected", { count: readiness.unconnectedLoadIds.length })]
      : []),
    ...issueCodes.map((code) => t(`powerDefence.issue.${code}`)),
    ...(campaign
      ? campaign.overWallet
        ? [t("powerDefence.powerOn.overWallet")]
        : []
      : cost > level.economy.startBudget
        ? [t("powerDefence.powerOn.overBudget")]
        : []),
  ];
}

/** The inspector (§7.4b): the design errors that keep power-on locked. */
function Inspector(props: {
  problems: string[];
  /** Cables bitten last night and kept as they were (campaign, §7.4c). */
  damaged: { cableId: string; n: number }[];
  onRelay: (cableId: string) => void;
}) {
  const { t } = useTranslation();
  const { problems, damaged } = props;
  return (
    <Stack
      gap={6}
      p="sm"
      style={{ borderRadius: 12, background: GAME.ground, border: `1px solid ${GAME.line}` }}
      data-testid="pd-inspector"
    >
      <Eyebrow color={problems.length + damaged.length > 0 ? GAME.warning : GAME.live}>{t("powerDefence.inspector.title")}</Eyebrow>
      {damaged.map(({ cableId, n }) => (
        <Group key={cableId} justify="space-between" wrap="nowrap" gap="xs" data-testid="pd-damaged-cable">
          <Text size="sm">
            <Text span c={GAME.warning} aria-hidden="true">
              •{" "}
            </Text>
            {t("powerDefence.inspector.damaged", { n })}
          </Text>
          <Button size="compact-sm" h={44} color={GAME.warning} autoContrast onClick={() => props.onRelay(cableId)}>
            {t("powerDefence.inspector.relay")}
          </Button>
        </Group>
      ))}
      {problems.length === 0 && damaged.length === 0 ? (
        <Text size="sm" data-testid="pd-power-on-status">
          {t("powerDefence.powerOn.ready")}
        </Text>
      ) : problems.length === 0 ? null : (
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
  /** The junction box the branch puts into another cable, if it does. */
  boxCost: number;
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
  const cost = steps * cable.costPerCell + (newCircuit ? breaker.cost : 0) + props.boxCost;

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

        {props.boxCost > 0 && (
          <Text size="sm" c="dimmed">
            {t("powerDefence.cableModal.withBox", { cost: props.boxCost })}
          </Text>
        )}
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

function Readout(props: {
  level: Level;
  design: Design;
  loads: PlacedLoad[];
  result: ReturnType<typeof preview>;
  locale: Locale;
  /** A campaign day: today's net cost against the wallet. */
  wallet: { net: number; wallet: number } | null;
}) {
  const { t } = useTranslation();
  const { level, design, loads, result, locale, wallet } = props;
  const solution = result.solution;
  const amps = (value: number) => formatQuantity(value, "A", locale);
  const volts = (value: number) => formatQuantity(value, "V", locale);
  const overBudget = wallet ? wallet.net > wallet.wallet : result.cost > level.economy.startBudget;

  return (
    <Card withBorder padding="md" radius="md" data-testid="pd-readout">
      <Stack gap="sm">
        <Group justify="space-between">
          <Title order={4}>{t("powerDefence.readout.title")}</Title>
          <Badge color={overBudget ? "red" : "gray"} variant="light">
            {wallet
              ? t("powerDefence.readout.today", { net: wallet.net, wallet: wallet.wallet })
              : t("powerDefence.readout.budget", { cost: result.cost, budget: level.economy.startBudget })}
          </Badge>
        </Group>

        {solution && (
          <>
            <Text>
              {t("powerDefence.readout.total", { current: amps(solution.totalCurrent_A) })}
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
                    <Text size="sm">{amps(breaker?.current_A ?? 0)}</Text>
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
                    <Table.Td>{amps(solved.current_A)}</Table.Td>
                    <Table.Td>
                      {`${volts(solved.voltageDrop_V)} (${formatPercent(solved.voltageDropPercent, locale)})`}
                      {solved.withinLimit === false && (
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

