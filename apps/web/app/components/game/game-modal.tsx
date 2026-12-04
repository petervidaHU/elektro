import type { ReactNode } from "react";
import { Modal } from "@mantine/core";
import { useMediaQuery } from "@mantine/hooks";
import { GAME_SCHEME, GAME_STYLE } from "./game-theme";

/**
 * Every extra step, input, validation and question of the game opens in this
 * modal (docs/POWER_DEFENCE.md §7.4a): centred on wide screens, full screen on
 * phones, so the thumb never has to reach a small dialog. It renders in a
 * portal, so it carries the game's dark scheme itself.
 */
export function GameModal(props: { opened: boolean; onClose: () => void; title: string; children: ReactNode; testId?: string }) {
  const phone = useMediaQuery("(max-width: 48em)");
  return (
    <Modal
      {...GAME_SCHEME}
      opened={props.opened}
      onClose={props.onClose}
      title={props.title}
      fullScreen={phone}
      centered
      size="md"
      radius="lg"
      data-testid={props.testId}
      styles={{ root: GAME_STYLE, title: { fontWeight: 700 } }}
    >
      {props.children}
    </Modal>
  );
}
