import { Button, Group, Stack, Text } from "@mantine/core";
import { useTranslation } from "react-i18next";
import { formatNumber, formatPercent, formatQuantity, powerDefence, type Locale } from "@elektro/shared";
import {
  circuitOf,
  loadName,
  removeCable,
  removeCircuit,
  type CellContent,
  type PlacedLoad,
  type preview,
} from "../../lib/power-defence-build";
import { GameModal } from "./game-modal";
import { GAME } from "./game-theme";

type Design = powerDefence.Design;
type Level = powerDefence.PlayableLevel;

function Row({ label, value }: { label: string; value: string }) {
  return (
    <Group justify="space-between" wrap="nowrap" gap="sm">
      <Text size="sm" c="dimmed">
        {label}
      </Text>
      <Text size="sm" ff="monospace" fw={600} ta="right">
        {value}
      </Text>
    </Group>
  );
}

/** The circuit's number on screen, or that the cable hangs on none. */
function useCircuitName(design: Design) {
  const { t } = useTranslation();
  return (circuitId: string | undefined) => {
    const index = design.circuits.findIndex((circuit) => circuit.id === circuitId);
    return index < 0 ? t("powerDefence.panel.unfed") : t("powerDefence.circuit", { n: index + 1 });
  };
}

/**
 * Investigate mode (Q45): what the tapped thing is and what the plan gives it.
 * Numbers are the readout's; wiring faults stay hidden until power-on (Q39).
 * A junction box is not shown here: its wiring is what there is to see.
 */
export function CellInfoModal(props: {
  level: Level;
  design: Design;
  content: Exclude<CellContent, { kind: "box" }>;
  loads: PlacedLoad[];
  result: ReturnType<typeof preview>;
  locale: Locale;
  onAbout: (partId: string) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const { level, design, content, loads, result, locale } = props;
  const circuitName = useCircuitName(design);
  const amps = (value: number) => formatQuantity(value, "A", locale);
  const volts = (value: number) => formatQuantity(value, "V", locale);
  const metres = (value: number) => formatQuantity(value, "m", locale);
  const size = (cable: powerDefence.DesignCable) =>
    formatQuantity(level.cableOptions.find((o) => o.id === cable.cableOptionId)!.crossSection_mm2, "mm²", locale);

  let title: string;
  let partId: string | null = null;
  let body: React.ReactNode;

  switch (content.kind) {
    case "board": {
      const { mainBreaker } = level.supply;
      title = t("powerDefence.info.board");
      partId = "mcb";
      body = (
        <>
          <Row label={t("powerDefence.briefing.mainBreaker")} value={amps(mainBreaker.rating_A)} />
          <Text size="xs" c="dimmed">
            {t("powerDefence.breakerData", {
              overload: amps(mainBreaker.overloadTripCurrent_A),
              instant: amps(mainBreaker.instantTripCurrent_A),
            })}
          </Text>
          <Row label={t("powerDefence.info.slots")} value={`${design.circuits.length} / ${level.board.slots}`} />
          {design.circuits.map((circuit) => {
            const breaker = level.breakerOptions.find((o) => o.id === circuit.breakerOptionId)!;
            const solved = result.solution?.breakers[powerDefence.circuitBreakerId(circuit.id)];
            return (
              <Row
                key={circuit.id}
                label={`${circuitName(circuit.id)} · ${amps(breaker.rating_A)}`}
                value={solved ? amps(solved.current_A) : "–"}
              />
            );
          })}
          {result.solution && <Row label={t("powerDefence.info.total")} value={amps(result.solution.totalCurrent_A)} />}
        </>
      );
      break;
    }
    case "load": {
      const load = design.loads.find((item) => item.id === content.loadId)!;
      const option = level.loadOptions.find((item) => item.id === load.optionId)!;
      const name = loadName(loads, load.id)!;
      const solved = result.unconnectedLoadIds.includes(load.id) ? undefined : result.solution?.loads[load.id];
      const feed = design.cables.find((cable) => {
        const end = powerDefence.routeEnd(cable.route);
        return end[0] === load.cell[0] && end[1] === load.cell[1];
      });
      const turret = level.night?.turrets[option.id];
      title = t(`powerDefence.load.${name.kind}`, name);
      partId = option.kind;
      body = (
        <>
          <Row label={t("powerDefence.info.power")} value={formatQuantity(option.power_W, "W", locale)} />
          <Row label={t("powerDefence.info.price")} value={t("powerDefence.library.cost", { cost: option.cost })} />
          {solved && feed ? (
            <>
              <Row label={t("powerDefence.info.circuit")} value={circuitName(circuitOf(level, design, feed.id))} />
              <Row label={t("powerDefence.readout.current")} value={amps(solved.current_A)} />
              <Row
                label={t("powerDefence.readout.drop")}
                value={`${volts(solved.voltageDrop_V)} (${formatPercent(solved.voltageDropPercent, locale)})`}
              />
            </>
          ) : (
            <Text size="sm" c={GAME.warning}>
              {t("powerDefence.readout.unconnected")}
            </Text>
          )}
          {option.maxVoltageDropPercent !== undefined && (
            <Row label={t("powerDefence.info.maxDrop")} value={formatPercent(option.maxVoltageDropPercent, locale)} />
          )}
          {option.kind === "lamp" && level.night && (
            <Row
              label={t("powerDefence.info.light")}
              value={t("powerDefence.info.cells", { n: formatNumber(level.night.lamp.radius_cells, locale) })}
            />
          )}
          {turret && (
            <>
              <Row
                label={t("powerDefence.info.range")}
                value={t("powerDefence.info.cells", { n: formatNumber(turret.range_cells, locale) })}
              />
              <Row
                label={t("powerDefence.info.damage")}
                value={t("powerDefence.info.perSecond", { n: formatNumber(turret.damagePerS, locale) })}
              />
              <Text size="xs" c="dimmed">
                {t("powerDefence.info.turretNote")}
              </Text>
            </>
          )}
        </>
      );
      break;
    }
    case "cables": {
      title = t("powerDefence.info.cable");
      partId = "cable";
      body = design.cables
        .filter((cable) => content.cableIds.includes(cable.id))
        .map((cable) => {
          const solved = result.solution?.cables[cable.id];
          return (
            <Stack key={cable.id} gap={4}>
              <Text fw={600}>
                {t("powerDefence.panel.cable", {
                  n: design.cables.indexOf(cable) + 1,
                  length: metres(powerDefence.cableLength(level, cable)),
                })}
              </Text>
              <Row label={t("powerDefence.cableModal.cable")} value={size(cable)} />
              <Row label={t("powerDefence.info.circuit")} value={circuitName(circuitOf(level, design, cable.id))} />
              {solved && <Row label={t("powerDefence.readout.current")} value={amps(solved.current_A)} />}
            </Stack>
          );
        });
      break;
    }
    case "crate":
      title = t("powerDefence.info.crate");
      body = <Text size="sm">{t("powerDefence.info.crateText", { count: level.crates.length })}</Text>;
      break;
    case "structure":
      title = t(`powerDefence.info.structure.${content.structure}`);
      body = <Text size="sm">{t(`powerDefence.info.structureText.${content.structure}`)}</Text>;
      break;
  }

  return (
    <GameModal opened onClose={props.onClose} title={title} testId="pd-info">
      <Stack gap="sm">
        {body}
        <Group grow>
          {partId && (
            <Button variant="default" onClick={() => props.onAbout(partId)}>
              {t("powerDefence.build.aboutPart")}
            </Button>
          )}
          <Button color={GAME.select} autoContrast onClick={props.onClose} data-testid="pd-info-close">
            {t("powerDefence.info.close")}
          </Button>
        </Group>
      </Stack>
    </GameModal>
  );
}

/** Destroy mode, when a tap is not enough: which circuit of the board, or which of the cables. */
export function RemoveModal(props: {
  level: Level;
  design: Design;
  content: Extract<CellContent, { kind: "board" | "cables" }>;
  locale: Locale;
  onRemove: (design: Design) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const { level, design, content, locale } = props;
  const circuitName = useCircuitName(design);
  const choices =
    content.kind === "board"
      ? design.circuits.map((circuit) => ({
          id: circuit.id,
          label: `${circuitName(circuit.id)} · ${formatQuantity(
            level.breakerOptions.find((o) => o.id === circuit.breakerOptionId)!.rating_A,
            "A",
            locale,
          )}`,
          next: () => removeCircuit(design, circuit.id),
        }))
      : design.cables
          .filter((cable) => content.cableIds.includes(cable.id))
          .map((cable) => ({
            id: cable.id,
            label: t("powerDefence.panel.cable", {
              n: design.cables.indexOf(cable) + 1,
              length: formatQuantity(powerDefence.cableLength(level, cable), "m", locale),
            }),
            next: () => removeCable(design, cable.id),
          }));

  return (
    <GameModal opened onClose={props.onClose} title={t(`powerDefence.remove.${content.kind}`)} testId="pd-remove">
      <Stack gap="sm">
        {content.kind === "board" && <Text size="sm">{t("powerDefence.remove.circuitNote")}</Text>}
        {choices.map((choice) => (
          <Button
            key={choice.id}
            variant="outline"
            color={GAME.warning}
            onClick={() => props.onRemove(choice.next())}
            data-testid={`pd-remove-${choice.id}`}
          >
            {choice.label}
          </Button>
        ))}
        <Button variant="default" onClick={props.onClose}>
          {t("powerDefence.cableModal.cancel")}
        </Button>
      </Stack>
    </GameModal>
  );
}

/** Build mode: several cables run through the tapped cell, so which one gets the junction box. */
export function BranchModal(props: {
  level: Level;
  design: Design;
  content: Extract<CellContent, { kind: "cables" }>;
  loads: PlacedLoad[];
  locale: Locale;
  onChoose: (cableId: string) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const { level, design, content, loads, locale } = props;
  /** Where a cable goes: the name of the load or box at its end. */
  const target = (cable: powerDefence.DesignCable) => {
    const node = powerDefence.nodeAt(level, design, powerDefence.routeEnd(cable.route));
    if (node.kind === "box") return t("powerDefence.boxName", { n: design.boxes.indexOf(node.box) + 1 });
    const name = node.kind === "load" ? loadName(loads, node.load.id) : null;
    return name ? t(`powerDefence.load.${name.kind}`, name) : "–";
  };

  return (
    <GameModal opened onClose={props.onClose} title={t("powerDefence.branch.title")} testId="pd-branch">
      <Stack gap="sm">
        {design.cables
          .filter((cable) => content.cableIds.includes(cable.id))
          .map((cable) => (
            <Button
              key={cable.id}
              variant="outline"
              color={GAME.select}
              onClick={() => props.onChoose(cable.id)}
              data-testid={`pd-branch-${cable.id}`}
            >
              {t("powerDefence.panel.cable", {
                n: design.cables.indexOf(cable) + 1,
                length: formatQuantity(powerDefence.cableLength(level, cable), "m", locale),
              })}{" "}
              {t("powerDefence.wiring.toward", { target: target(cable) })}
            </Button>
          ))}
        <Button variant="default" onClick={props.onClose}>
          {t("powerDefence.cableModal.cancel")}
        </Button>
      </Stack>
    </GameModal>
  );
}
