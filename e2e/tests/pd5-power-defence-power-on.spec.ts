import { expect, test } from "@playwright/test";
import hu from "../../apps/web/app/i18n/locales/hu/common.json" with { type: "json" };
import { E2E_TEACHER } from "../global-setup";
import { buildFirstLight, logIn, startBuild } from "../helpers";

/**
 * PD-M1 (docs/POWER_DEFENCE.md §7.5), the vertical slice: build a circuit by
 * touch, switch it on with one tap (no question in between, Q41), see what
 * happened at power-on and find the run in History.
 *
 * t1-first-light is still unreviewed (Q32), so students only see it when the
 * admin allows drafts; until a teacher reviews it, the e2e teacher plays.
 */
test("PD-M1: build, power on, power-on results, History", async ({ page }) => {
  await logIn(page, E2E_TEACHER.email, E2E_TEACHER.password);
  await page.goto("/hu/game/power-defence");
  await page.getByTestId("pd-level-t1-first-light").tap();
  await startBuild(page);
  const canvas = page.getByTestId("pd-canvas");

  // Power-on waits until every load is connected.
  const powerOn = page.getByTestId("pd-power-on");
  await expect(powerOn).toBeDisabled();
  await buildFirstLight(page, canvas);
  await expect(powerOn).toBeEnabled();
  await powerOn.tap();

  // The night comes first (PD4); its own test plays it, this one goes on to the results.
  await expect(page).toHaveURL(/\/hu\/game\/power-defence\/runs\/[0-9a-f-]{36}\/night$/);
  await page.goto(page.url().replace(/\/night$/, ""));
  await expect(page.getByTestId("pd-power-on-result")).toContainText(hu.powerDefence.results.allWell);

  // The run is in History, and the day's design is kept: back on the briefing,
  // the campaign continues where it was (§7.4c).
  await page.getByRole("link", { name: hu.powerDefence.results.toLevel }).tap();
  await page.getByTestId("pd-continue").tap();
  await expect(page.getByTestId("pd-readout").getByText(hu.powerDefence.readout.unconnected)).toHaveCount(0);
  await expect(page.getByTestId("pd-power-on")).toBeEnabled();

  await page.goto("/hu/history");
  await expect(page.locator('[data-entry-kind="game"]').first()).toContainText(
    hu.powerDefence.levels["t1-first-light"].title,
  );
});
