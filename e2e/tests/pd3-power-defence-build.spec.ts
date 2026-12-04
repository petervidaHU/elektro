import { expect, test } from "@playwright/test";
import hu from "../../apps/web/app/i18n/locales/hu/common.json" with { type: "json" };
import { E2E_TEACHER } from "../global-setup";
import { buildFirstLight, logIn } from "../helpers";

/**
 * PD3 (docs/POWER_DEFENCE.md §7.4): one level can be built with touch only on
 * a phone viewport. The level is still unreviewed (Q32), so a teacher plays it;
 * students see it once it is reviewed or the admin allows drafts.
 */
test("PD3: a level is built by touch only and the readout follows the design", async ({ page }) => {
  // Six cables, each with a bottom sheet that animates open and closed.
  test.setTimeout(90_000);
  await logIn(page, E2E_TEACHER.email, E2E_TEACHER.password);
  await page.getByRole("link", { name: new RegExp(hu.home.game.title.replace(/[()]/g, "\\$&")) }).tap();
  await expect(page).toHaveURL(/\/hu\/game\/power-defence$/);
  await page.getByTestId("pd-level-t1-first-light").tap();
  await expect(page.getByRole("heading", { name: hu.powerDefence.levels["t1-first-light"].title })).toBeVisible();

  const canvas = page.getByTestId("pd-canvas");
  await expect(canvas).toHaveAttribute("data-cell-size", /\d+/);
  const readout = page.getByTestId("pd-readout");
  await expect(readout.getByText(hu.powerDefence.readout.unconnected)).toHaveCount(4);

  // Board (3,11) up to a junction, then out to every lamp and the turret.
  await buildFirstLight(page, canvas);

  await expect(readout.getByText(hu.powerDefence.readout.unconnected)).toHaveCount(0);
  // 115 W at 230 V is 0,5 A; the total stays hidden: it is the level's prediction.
  await expect(readout.getByTestId("pd-load-lamp1")).toContainText("0,5");
  await expect(readout).toContainText(hu.powerDefence.readout.total.replace("{{current}}", "?"));
  await expect(readout).toContainText("30 / 80");

  // A cable can be thickened from the panel; the cost follows.
  await page.getByRole("radiogroup", { name: hu.powerDefence.sheet.cable }).first().getByText("2,5 mm²").tap();
  await expect(readout).toContainText("34 / 80");
});
