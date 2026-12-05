import { expect, test } from "@playwright/test";
import hu from "../../apps/web/app/i18n/locales/hu/common.json" with { type: "json" };
import { E2E_PLAYER } from "../global-setup";
import { buildFirstLight, logIn, startBuild, typeOnKeypad } from "../helpers";

/**
 * Q39 (docs/POWER_DEFENCE.md §7.4a): junction boxes are wired wire by wire,
 * and nothing is refused while building. A wrong join shows its consequence
 * at power-on: here L and N of the feeding cable share a connector in the
 * first box, a short circuit that trips the circuit's breaker.
 */
test("Q39: a box wired wrong by touch shows its consequence at power-on", async ({ page }) => {
  await logIn(page, E2E_PLAYER.email, E2E_PLAYER.password);
  await page.goto("/hu/game/power-defence");
  await page.getByTestId("pd-level-t1-first-light").tap();
  await startBuild(page);
  const canvas = page.getByTestId("pd-canvas");

  await buildFirstLight(page, canvas, [
    "k1.L k1.N k2.L k3.L k4.L",
    "k2.N k3.N k4.N",
    "k1.PE k2.PE k3.PE k4.PE",
  ]);
  // Nothing flags the mistake before power-on.
  await expect(page.getByTestId("pd-inspector")).toContainText(hu.powerDefence.powerOn.ready);

  await page.getByTestId("pd-power-on").tap();
  const sheet = page.getByRole("dialog", { name: hu.powerDefence.predict.title });
  await typeOnKeypad(sheet, "4,5");
  await sheet.getByTestId("pd-predict-submit").tap();

  // The night comes first (PD4); its own test plays it, this one goes on to the results.
  await expect(page).toHaveURL(/\/hu\/game\/power-defence\/runs\/[0-9a-f-]{36}\/night$/);
  await page.goto(page.url().replace(/\/night$/, ""));
  const result = page.getByTestId("pd-power-on-result");
  await expect(result).not.toContainText(hu.powerDefence.results.allWell);
  const fault = result.getByTestId("pd-wiring-fault");
  await expect(fault).toContainText("1. kötődoboz: az L és az N egy összekötőben van: rövidzárlat.");
  // About 267 A also reaches the main breaker's 125 A instant threshold: both trip (not selective).
  await expect(fault).toContainText("Azonnal kiold: a főkapcsoló, a(z) 1. áramkör kismegszakítója.");
  await expect(result.getByTestId("pd-dark-loads")).toContainText("1. lámpa");
});
