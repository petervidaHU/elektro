import { useEffect, useMemo, useRef, useState } from "react";
import { Badge, Button, Card, Group, Progress, SegmentedControl, Stack, Text, Title } from "@mantine/core";
import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";
import { Form, redirect, useLoaderData, useNavigation } from "react-router";
import { DEFAULT_LOCALE, formatNumber, formatQuantity, isLocale, powerDefence } from "@elektro/shared";
import type { BreadcrumbHandle } from "../components/app-shell/breadcrumbs";
import { PowerDefenceCanvas, type CanvasCable, type CanvasLoad } from "../components/game/power-defence-canvas";
import { Eyebrow, GAME, GameScreen } from "../components/game/game-theme";
import { localePath } from "../i18n/locale";
import { ApiError, apiFetch } from "../lib/api";
import { isStrongLoad, loadName, placedLoads } from "../lib/power-defence-build";
import type { CampaignResponse } from "../lib/power-defence-campaign";
import { requireUser } from "../lib/session";
import { useLayoutData } from "../lib/use-layout-data";
import type { Route } from "./+types/game-night";

type NightAction = powerDefence.NightAction;
type NightState = powerDefence.NightState;

interface NightRun {
  id: string;
  userId: string;
  levelId: string;
  design: powerDefence.Design;
  seed: number | null;
  hasNight: boolean;
  night: unknown;
  campaignId: string | null;
  nightIndex: number | null;
  level: powerDefence.PlayableLevel | null;
}

/**
 * The night (docs/POWER_DEFENCE.md §7.3, PD4): the design built in the day is
 * attacked. The browser runs the shared simulation from the run's seed at a
 * fixed step and logs every tap with its step; at dawn the log goes to the
 * API, which replays it and stores its own outcome. Only the player's own,
 * unplayed night opens here; anything else goes to the results.
 */
export async function loader({ request, params }: Route.LoaderArgs) {
  const locale = isLocale(params.locale) ? params.locale : DEFAULT_LOCALE;
  const user = await requireUser(request, locale);
  const results = localePath(locale, `game/power-defence/runs/${params.runId}`);
  let run: NightRun;
  try {
    ({ run } = await apiFetch<{ run: NightRun }>(request, `/api/game/runs/${encodeURIComponent(params.runId)}`));
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) throw new Response(null, { status: 404 });
    throw error;
  }
  if (run.userId !== user.id || !run.hasNight || run.night || run.seed === null || !run.level?.nights.length) throw redirect(results);
  if (run.campaignId === null || run.nightIndex === null) {
    return { run: { ...run, seed: run.seed, level: run.level }, campaign: null };
  }
  // A campaign night (§7.4c): played with the crates the nights before left;
  // once the campaign has moved past this night, only the results are left.
  const { campaign, day } = await apiFetch<CampaignResponse>(request, `/api/game/campaigns/${encodeURIComponent(run.campaignId)}`);
  if (campaign.status !== "active" || campaign.night !== run.nightIndex) throw redirect(results);
  return {
    run: { ...run, seed: run.seed, level: run.level },
    campaign: { night: run.nightIndex, nightCount: campaign.nightCount, crates: day.crates },
  };
}

/** Dawn: the tap log goes to the API (never an outcome), then the results show the server's replay. */
export async function action({ request, params }: Route.ActionArgs) {
  const locale = isLocale(params.locale) ? params.locale : DEFAULT_LOCALE;
  const form = await request.formData();
  let actions: unknown;
  try {
    actions = JSON.parse(String(form.get("actions")));
  } catch {
    actions = [];
  }
  try {
    await apiFetch(request, `/api/game/runs/${encodeURIComponent(params.runId)}/night`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ actions }),
    });
  } catch (error) {
    // Played already (another tab): the results show the stored night.
    if (!(error instanceof ApiError && error.status === 409)) throw error;
  }
  return redirect(localePath(locale, `game/power-defence/runs/${params.runId}`));
}

export const handle: BreadcrumbHandle = {
  breadcrumbs: (data) => {
    const id = (data as { run?: NightRun } | undefined)?.run?.levelId ?? "";
    return [
      { labelKey: "powerDefence.title", path: "game/power-defence" },
      { labelKey: `powerDefence.levels.${id}.title`, path: `game/power-defence/${id}` },
      { labelKey: "powerDefence.night.title" },
    ];
  },
};

const SPEEDS = ["1", "2", "4"] as const;
/** Longest real-time gap one frame may catch up (a backgrounded tab does not fast-forward the night). */
const MAX_FRAME_S = 0.25;

type Phase = "ready" | "running" | "paused";

const actionKey = (action: NightAction) => (action.kind === "breaker" ? `b:${action.breakerId}` : `l:${action.loadId}`);

export default function PowerDefenceNight() {
  const { t } = useTranslation();
  const { locale } = useLayoutData();
  const { run, campaign } = useLoaderData<typeof loader>();
  const { level, design } = run;
  const ctx = useMemo(
    () => powerDefence.nightContext(level, design, campaign ? { night: campaign.night, crates: campaign.crates } : {}),
    [level, design, campaign],
  );
  const loads = useMemo(() => placedLoads(level, design), [level, design]);
  const navigation = useNavigation();

  const [state, setState] = useState<NightState>(() => powerDefence.startNight(ctx, run.seed));
  const [phase, setPhase] = useState<Phase>("ready");
  const [speed, setSpeed] = useState<(typeof SPEEDS)[number]>("1");
  /** Taps waiting for the next step (a tap during the pause waits for the resume). */
  const [pending, setPending] = useState<NightAction[]>([]);
  /** The tap log, set at the end of the night for the dawn form. */
  const [finalLog, setFinalLog] = useState<powerDefence.LoggedAction[] | null>(null);
  const live = useRef({ state, pending, speed: 1, log: [] as powerDefence.LoggedAction[] });
  useEffect(() => {
    live.current.pending = pending;
  }, [pending]);
  useEffect(() => {
    live.current.speed = Number(speed);
  }, [speed]);

  // The fixed-step loop: real time accumulates, the simulation steps at STEP_S.
  useEffect(() => {
    if (phase !== "running") return;
    let frame = 0;
    let last = performance.now();
    let carry = 0;
    const tick = (now: number) => {
      carry += (Math.min(now - last, MAX_FRAME_S * 1000) / 1000) * live.current.speed;
      last = now;
      let next = live.current.state;
      let stepped = false;
      while (carry >= powerDefence.STEP_S && !next.ended) {
        const actions = live.current.pending;
        if (actions.length > 0) {
          for (const action of actions) live.current.log.push({ step: next.step, action });
          live.current.pending = [];
          setPending([]);
        }
        next = powerDefence.stepNight(ctx, next, actions);
        carry -= powerDefence.STEP_S;
        stepped = true;
      }
      if (stepped) {
        live.current.state = next;
        setState(next);
      }
      if (next.ended) setFinalLog([...live.current.log]);
      else frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [phase, ctx]);

  function act(action: NightAction) {
    if (state.ended) return;
    // A second tap on the same switch before the next step replaces the first.
    setPending([...pending.filter((item) => actionKey(item) !== actionKey(action)), action]);
  }

  // What the switches show: the simulation, with the taps that wait for the next step.
  const breakerShown = (id: string): powerDefence.BreakerState => {
    const tap = pending.find((item) => item.kind === "breaker" && item.breakerId === id);
    return tap ? (tap.on ? "on" : "off") : (state.breakers[id] ?? "on");
  };
  const loadOffShown = (id: string) => {
    const tap = pending.find((item) => item.kind === "load" && item.loadId === id);
    return tap ? !tap.on : state.loadsOff.includes(id);
  };

  const nameOf = (loadId: string) => {
    const name = loadName(loads, loadId);
    return name ? t(`powerDefence.load.${name.kind}`, name) : loadId;
  };
  const breakerName = (index: number) => (index === 0 ? t("powerDefence.night.mainBreaker") : t("powerDefence.circuit", { n: index }));
  const cableNo = (cableId: string) => design.cables.findIndex((cable) => cable.id === cableId) + 1;

  const t_s = state.step * powerDefence.STEP_S;
  const left_s = Math.max(0, ctx.night.duration_s - t_s);
  const storeShare = state.storeHealth / ctx.night.storeHealth;
  const cableLive = (cableId: string) =>
    (ctx.cableBreakers[cableId] ?? []).length > 0 && ctx.cableBreakers[cableId]!.every((id) => state.breakers[id] === "on");

  const canvasCables: CanvasCable[] = design.cables.map((cable) => ({
    id: cable.id,
    route: cable.route,
    live: cableLive(cable.id),
    crossSection_mm2: level.cableOptions.find((o) => o.id === cable.cableOptionId)?.crossSection_mm2 ?? 1.5,
  }));
  const canvasLoads: CanvasLoad[] = ctx.loads.map((load) => ({
    id: load.id,
    kind: load.kind,
    cell: load.cell,
    glow: state.power[load.id] ?? 0,
    warning: false,
    strong: isStrongLoad(level, load.optionId),
    radius_cells: load.kind === "lamp" ? powerDefence.lampRadius(ctx, state, load.id) : undefined,
    off: loadOffShown(load.id),
  }));
  const canvasBoxes = design.boxes.map((box) => ({
    id: box.id,
    cell: box.cell,
    ok: true,
    live: design.cables.some((cable) => powerDefence.sameCell(powerDefence.routeEnd(cable.route), box.cell) && cableLive(cable.id)),
  }));
  const zombieById = new Map(state.zombies.map((zombie) => [zombie.id, zombie]));
  const night = {
    zombies: state.zombies.map((zombie) => ({
      id: zombie.id,
      kind: zombie.kind,
      x: zombie.x,
      y: zombie.y,
      lit: powerDefence.isLit(ctx, state, zombie.x, zombie.y),
    })),
    beams: Object.entries(state.firing).flatMap(([loadId, zombieId]) => {
      const load = ctx.loads.find((item) => item.id === loadId);
      const zombie = zombieById.get(zombieId);
      return load && zombie ? [{ from: load.cell, x: zombie.x, y: zombie.y }] : [];
    }),
    damage: state.damage.map((item) => item.cell),
  };

  function onCellTap(cell: powerDefence.Cell) {
    const load = ctx.loads.find((item) => powerDefence.sameCell(item.cell, cell));
    if (load && phase !== "ready") act({ kind: "load", loadId: load.id, on: loadOffShown(load.id) });
  }

  const seconds = (value: number) => formatQuantity(Math.ceil(value), "s", locale, { maximumFractionDigits: 0 });
  const recent = state.events.slice(-6).reverse();

  return (
    <GameScreen testId="pd-night">
      <Stack gap="md">
        <Stack gap={4}>
          <Eyebrow color={GAME.threat}>
            {campaign
              ? t("powerDefence.night.campaignEyebrow", { night: campaign.night + 1, count: campaign.nightCount })
              : t("powerDefence.night.eyebrow")}
          </Eyebrow>
          <Title order={2}>{t("powerDefence.night.title")}</Title>
          <Text c="dimmed">{t(`powerDefence.levels.${run.levelId}.title`)}</Text>
        </Stack>

        {phase === "ready" && (
          <Card withBorder padding="md" radius="md">
            <Stack gap="sm">
              <Text>{t("powerDefence.night.intro")}</Text>
              <Text size="sm" c="dimmed">
                {t("powerDefence.night.controls")}
              </Text>
              <Button size="lg" color={GAME.threat} onClick={() => setPhase("running")} data-testid="pd-night-start">
                {t("powerDefence.night.start")}
              </Button>
            </Stack>
          </Card>
        )}

        {state.ended && (
          <Card withBorder padding="md" radius="md" data-testid="pd-night-end" data-ended={state.ended}>
            <Stack gap="sm">
              <Title order={3}>{t(`powerDefence.night.ended.${state.ended}`)}</Title>
              <Form method="post">
                <input type="hidden" name="actions" value={JSON.stringify(finalLog ?? [])} />
                <Button
                  type="submit"
                  fullWidth
                  size="lg"
                  color={GAME.live}
                  autoContrast
                  loading={navigation.state !== "idle"}
                  data-testid="pd-night-results"
                >
                  {t("powerDefence.night.toResults")}
                </Button>
              </Form>
            </Stack>
          </Card>
        )}

        <Group gap="md" wrap="wrap" data-testid="pd-night-hud">
          <Stack gap={0}>
            <Text size="xs" c="dimmed">
              {t("powerDefence.night.timeLeft")}
            </Text>
            <Text fw={700} data-testid="pd-night-time">
              {seconds(left_s)}
            </Text>
          </Stack>
          <Stack gap={2} style={{ flex: 1, minWidth: 120 }}>
            <Text size="xs" c="dimmed">
              {t("powerDefence.night.store")}
            </Text>
            <Progress
              value={Math.max(0, storeShare) * 100}
              color={storeShare < 0.3 ? GAME.threat : GAME.structure}
              aria-label={t("powerDefence.night.store")}
              data-testid="pd-night-store"
            />
          </Stack>
          <Stack gap={0}>
            <Text size="xs" c="dimmed">
              {t("powerDefence.night.crates")}
            </Text>
            <Text fw={700} data-testid="pd-night-crates">
              {state.crates.length} / {ctx.level.crates.length}
            </Text>
          </Stack>
          <Stack gap={0}>
            <Text size="xs" c="dimmed">
              {t("powerDefence.night.killed")}
            </Text>
            <Text fw={700}>{formatNumber(state.killed, locale)}</Text>
          </Stack>
        </Group>

        {phase !== "ready" && !state.ended && (
          <Group gap="xs" grow>
            <Button
              variant={phase === "paused" ? "filled" : "default"}
              color={GAME.select}
              onClick={() => setPhase(phase === "paused" ? "running" : "paused")}
              data-testid="pd-night-pause"
              aria-pressed={phase === "paused"}
            >
              {t(phase === "paused" ? "powerDefence.night.resume" : "powerDefence.night.pause")}
            </Button>
            <SegmentedControl
              aria-label={t("powerDefence.night.speed")}
              value={speed}
              onChange={(value) => setSpeed(value as (typeof SPEEDS)[number])}
              data={SPEEDS.map((value) => ({ value, label: t("powerDefence.night.speedValue", { n: value }) }))}
              data-testid="pd-night-speed"
            />
          </Group>
        )}
        {phase === "paused" && !state.ended && (
          <Text size="sm" c="dimmed" role="status">
            {t("powerDefence.night.paused")}
          </Text>
        )}

        <PowerDefenceCanvas
          grid={level.grid}
          board={{ cell: level.board.cell, slots: level.board.slots, used: design.circuits.length }}
          structures={level.structures}
          crates={state.crates}
          loads={canvasLoads}
          boxes={canvasBoxes}
          cables={canvasCables}
          starts={[]}
          selectedStart={null}
          pendingRoute={null}
          onCellTap={onCellTap}
          label={t("powerDefence.night.canvasLabel")}
          labels={{ store: t("powerDefence.map.store") }}
          night={night}
          testId="pd-night-map"
        />

        <Card withBorder padding="md" radius="md" data-testid="pd-night-board">
          <Stack gap="xs">
            <Title order={4}>{t("powerDefence.night.board")}</Title>
            {ctx.breakerIds.map((id, index) => {
              const shown = breakerShown(id);
              return (
                <Group key={id} justify="space-between" wrap="wrap" gap="xs" data-testid={`pd-breaker-${id}`} data-state={shown}>
                  <Stack gap={0}>
                    <Text fw={600}>{breakerName(index)}</Text>
                    <Group gap="xs">
                      <Badge color={shown === "on" ? GAME.live : shown === "tripped" ? GAME.warning : "gray"} variant="light">
                        {t(`powerDefence.night.breakerState.${shown}`)}
                      </Badge>
                      <Text size="sm" c="dimmed">
                        {formatQuantity(state.current[id] ?? 0, "A", locale, { maximumSignificantDigits: 3 })}
                      </Text>
                    </Group>
                  </Stack>
                  <Button
                    variant={shown === "on" ? "default" : "filled"}
                    color={shown === "on" ? undefined : GAME.live}
                    autoContrast
                    disabled={phase === "ready" || Boolean(state.ended)}
                    onClick={() => act({ kind: "breaker", breakerId: id, on: shown !== "on" })}
                    data-testid={`pd-breaker-${id}-toggle`}
                  >
                    {t(shown === "on" ? "powerDefence.night.switchOff" : "powerDefence.night.switchOn")}
                  </Button>
                </Group>
              );
            })}
          </Stack>
        </Card>

        <Card withBorder padding="md" radius="md" data-testid="pd-night-loads">
          <Stack gap="xs">
            <Title order={4}>{t("powerDefence.night.loads")}</Title>
            {ctx.loads.map((load) => {
              const off = loadOffShown(load.id);
              const dark = !off && (state.power[load.id] ?? 0) === 0;
              return (
                <Group key={load.id} justify="space-between" wrap="wrap" gap="xs">
                  <Stack gap={0}>
                    <Text fw={600}>{nameOf(load.id)}</Text>
                    <Text size="sm" c="dimmed">
                      {t(`powerDefence.night.loadState.${off ? "off" : dark ? "dark" : "on"}`)}
                    </Text>
                  </Stack>
                  <Button
                    variant="default"
                    disabled={phase === "ready" || Boolean(state.ended)}
                    onClick={() => act({ kind: "load", loadId: load.id, on: off })}
                    data-testid={`pd-night-load-${load.id}`}
                  >
                    {t(off ? "powerDefence.night.loadOn" : "powerDefence.night.loadOff")}
                  </Button>
                </Group>
              );
            })}
          </Stack>
        </Card>

        <Card withBorder padding="md" radius="md">
          <Stack gap="xs">
            <Title order={4}>{t("powerDefence.night.log")}</Title>
            {recent.length === 0 ? (
              <Text size="sm" c="dimmed">
                {t("powerDefence.night.logEmpty")}
              </Text>
            ) : (
              <Stack gap={4} component="ul" style={{ listStyle: "none", padding: 0, margin: 0 }} data-testid="pd-night-log">
                {recent.map((event, index) => (
                  <Text key={`${event.t_s}-${index}`} size="sm" component="li">
                    <Text span c="dimmed">
                      {seconds(event.t_s)}{" "}
                    </Text>
                    {eventText(event, breakerName, ctx.breakerIds, cableNo, t)}
                  </Text>
                ))}
              </Stack>
            )}
          </Stack>
        </Card>
      </Stack>
    </GameScreen>
  );
}

function eventText(
  event: powerDefence.NightEvent,
  breakerName: (index: number) => string,
  breakerIds: readonly string[],
  cableNo: (cableId: string) => number,
  t: TFunction,
): string {
  switch (event.kind) {
    case "wave":
      return t("powerDefence.night.event.wave", { n: event.index + 1 });
    case "trip":
      return t("powerDefence.night.event.trip", {
        breaker: breakerName(breakerIds.indexOf(event.breakerId)),
        cause: t(`powerDefence.night.cause.${event.cause}`),
      });
    case "cable-bitten":
      return t("powerDefence.night.event.cable-bitten", { n: cableNo(event.cableId) });
    default:
      return t(`powerDefence.night.event.${event.kind}`);
  }
}
