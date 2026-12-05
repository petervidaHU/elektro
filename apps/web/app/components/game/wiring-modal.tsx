import { useState } from "react";
import { Badge, Button, Card, Group, Stack, Text, Title, UnstyledButton } from "@mantine/core";
import { useTranslation } from "react-i18next";
import { powerDefence } from "@elektro/shared";
import { joinWires, loadName, sameWire, unjoinWire, type PlacedLoad } from "../../lib/power-defence-build";
import { GameModal } from "./game-modal";
import { GAME } from "./game-theme";

type Design = powerDefence.Design;
type Wire = powerDefence.Wire;
type Conductor = powerDefence.Conductor;

/** Insulation colours of a single-phase cable: L brown, N blue, PE green-yellow. */
const CONDUCTOR_COLOUR: Record<Conductor, string> = { L: "#9A6234", N: "#2F7BD9", PE: "#7DBE3C" };
const PE_STRIPES = "repeating-linear-gradient(135deg, #7DBE3C 0 6px, #E8D84A 6px 12px)";

/**
 * Wiring a junction box wire by wire (docs/POWER_DEFENCE.md §7.4a, Q39): pick
 * wires, then put them into a connector, or into a new one. A wire in a
 * connector is taken out with a tap. Nothing is refused: what the wiring does
 * shows at power-on. Every change applies to the design at once.
 */
export function WiringModal(props: {
  design: Design;
  boxId: string;
  loads: PlacedLoad[];
  onChange: (design: Design) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const { design, boxId } = props;
  const [picked, setPicked] = useState<Wire[]>([]);
  const box = design.boxes.find((item) => item.id === boxId);
  if (!box) return null;

  const cables = powerDefence
    .cablesAtBox(design, box)
    // The feeding cable first.
    .sort((a, b) => Number(powerDefence.sameCell(a.route[0]!, box.cell)) - Number(powerDefence.sameCell(b.route[0]!, box.cell)));
  const cableNo = (cableId: string) => design.cables.findIndex((cable) => cable.id === cableId) + 1;
  const connectorOf = (wire: Wire) => box.connectors.findIndex((connector) => connector.wires.some((item) => sameWire(item, wire)));
  const isPicked = (wire: Wire) => picked.some((item) => sameWire(item, wire));

  function role(cable: powerDefence.DesignCable): string {
    if (powerDefence.sameCell(powerDefence.routeEnd(cable.route), box!.cell)) return t("powerDefence.wiring.feeding");
    const end = powerDefence.routeEnd(cable.route);
    const load = design.loads.find((item) => powerDefence.sameCell(item.cell, end));
    const name = load ? loadName(props.loads, load.id) : null;
    return t("powerDefence.wiring.toward", {
      target: name ? t(`powerDefence.load.${name.kind}`, name) : t("powerDefence.wiring.box"),
    });
  }

  function put(target: number | "new") {
    props.onChange(joinWires(design, boxId, picked, target));
    setPicked([]);
  }

  const wireName = (wire: Wire) => t("powerDefence.wiring.wire", { n: cableNo(wire.cableId), conductor: wire.conductor });

  return (
    <GameModal opened onClose={props.onClose} title={t("powerDefence.wiring.title")} testId="pd-wiring">
      <Stack gap="md">
        <Text size="sm">{t("powerDefence.wiring.explain")}</Text>

        {cables.length === 0 && <Text c="dimmed">{t("powerDefence.wiring.noCables")}</Text>}
        {cables.map((cable) => (
          <Stack key={cable.id} gap={6}>
            <Text size="sm" fw={600}>
              {t("powerDefence.wiring.cable", { n: cableNo(cable.id) })} · {role(cable)}
            </Text>
            <Group gap="xs" grow>
              {powerDefence.CONDUCTORS.map((conductor) => {
                const wire = { cableId: cable.id, conductor };
                const selected = isPicked(wire);
                const inConnector = connectorOf(wire);
                return (
                  <UnstyledButton
                    key={conductor}
                    data-testid={`pd-wire-${cable.id}-${conductor}`}
                    aria-pressed={selected}
                    aria-label={wireName(wire)}
                    onClick={() => setPicked(selected ? picked.filter((item) => !sameWire(item, wire)) : [...picked, wire])}
                    style={{
                      minHeight: 48,
                      borderRadius: 8,
                      border: `3px solid ${selected ? GAME.select : CONDUCTOR_COLOUR[conductor]}`,
                      background: selected ? GAME.surfaceHover : GAME.surface,
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "center",
                      gap: 6,
                      color: GAME.text,
                      fontWeight: 700,
                    }}
                  >
                    <span
                      aria-hidden="true"
                      style={{
                        width: 14,
                        height: 14,
                        borderRadius: 3,
                        background: conductor === "PE" ? PE_STRIPES : CONDUCTOR_COLOUR[conductor],
                      }}
                    />
                    {conductor}
                    {inConnector >= 0 && (
                      <Badge size="xs" variant="light" color="gray">
                        #{inConnector + 1}
                      </Badge>
                    )}
                  </UnstyledButton>
                );
              })}
            </Group>
          </Stack>
        ))}

        <Title order={5}>{t("powerDefence.wiring.connectors")}</Title>
        {box.connectors.length === 0 && <Text size="sm" c="dimmed">{t("powerDefence.wiring.noConnectors")}</Text>}
        {box.connectors.map((connector, index) => (
          <Card key={index} withBorder padding="sm" radius="md" data-testid={`pd-connector-${index + 1}`}>
            <Stack gap="xs">
              <Group justify="space-between">
                <Text fw={600}>{t("powerDefence.wiring.connector", { n: index + 1 })}</Text>
                <Button
                  size="sm"
                  variant="light"
                  color={GAME.select}
                  disabled={picked.length === 0}
                  onClick={() => put(index)}
                  data-testid={`pd-connector-${index + 1}-add`}
                >
                  {t("powerDefence.wiring.addHere")}
                </Button>
              </Group>
              <Group gap="xs">
                {connector.wires.map((wire) => (
                  <Button
                    key={`${wire.cableId}-${wire.conductor}`}
                    size="sm"
                    variant="default"
                    leftSection={
                      <span
                        aria-hidden="true"
                        style={{
                          width: 12,
                          height: 12,
                          borderRadius: 3,
                          background: wire.conductor === "PE" ? PE_STRIPES : CONDUCTOR_COLOUR[wire.conductor],
                        }}
                      />
                    }
                    rightSection="×"
                    aria-label={t("powerDefence.wiring.remove", { wire: wireName(wire) })}
                    onClick={() => props.onChange(unjoinWire(design, boxId, wire))}
                  >
                    {wireName(wire)}
                  </Button>
                ))}
              </Group>
            </Stack>
          </Card>
        ))}
        <Button
          variant="light"
          color={GAME.select}
          disabled={picked.length === 0}
          onClick={() => put("new")}
          data-testid="pd-connector-new"
        >
          {t("powerDefence.wiring.newConnector", { count: picked.length })}
        </Button>
        <Button color={GAME.select} autoContrast onClick={props.onClose} data-testid="pd-wiring-done">
          {t("powerDefence.wiring.done")}
        </Button>
      </Stack>
    </GameModal>
  );
}
