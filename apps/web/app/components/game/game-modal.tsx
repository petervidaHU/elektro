import type { ReactNode } from "react";
import { Modal } from "@mantine/core";
import { useMediaQuery } from "@mantine/hooks";

/**
 * Every extra step, input, validation and question of the game opens in this
 * modal (docs/POWER_DEFENCE.md §7.4a): centred on wide screens, full screen on
 * phones, so the thumb never has to reach a small dialog.
 */
export function GameModal(props: { opened: boolean; onClose: () => void; title: string; children: ReactNode; testId?: string }) {
  const phone = useMediaQuery("(max-width: 48em)");
  return (
    <Modal
      opened={props.opened}
      onClose={props.onClose}
      title={props.title}
      fullScreen={phone}
      centered
      size="md"
      data-testid={props.testId}
    >
      {props.children}
    </Modal>
  );
}
