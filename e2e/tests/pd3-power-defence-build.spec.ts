import { expect, test } from "@playwright/test";
import hu from "../../apps/web/app/i18n/locales/hu/common.json" with { type: "json" };
import { E2E_TEACHER } from "../global-setup";
import { buildFirstLight, logIn, pickPart, tapCell } from "../helpers";

/**
 * PD3 / PD3b (docs/POWER_DEFENCE.md §7.4a): a level is built with touch only
 * on a phone viewport, from the parts library, with every extra step in a
 * modal. The level is still unreviewed (Q32), so a teacher plays it; students
 * see it once it is reviewed or the admin allows drafts.
 */
test("PD3b: a level is built from the parts library by touch only; the readout follows the design", async ({ page }) => {
  await logIn(page, E2E_TEACHER.email, E2E_TEACHER.password);
  await page.getByRole("link", { name: new RegExp(hu.home.game.title.replace(/[()]/g, "\\$&")) }).tap();
  await expect(page).toHaveURL(/\/hu\/game\/power-defence$/);
  await page.getByTestId("pd-level-t1-first-light").tap();
  await expect(page.getByRole("heading", { name: hu.powerDefence.levels["t1-first-light"].title })).toBeVisible();

  const canvas = page.getByTestId("pd-canvas");
  await expect(canvas).toHaveAttribute("data-cell-size", /\d+/);
  const readout = page.getByTestId("pd-readout");
  await expect(readout).toContainText(hu.powerDefence.readout.nothingPlaced);

  // A tap the rules do not allow explains itself in a modal: cables never start mid-air.
  await pickPart(page, "cable-cu-1.5");
  await tapCell(canvas, 0, 0);
  const notice = page.getByRole("dialog", { name: hu.powerDefence.notice.title });
  await expect(notice).toContainText(hu.powerDefence.notice["cable-wrong-start"]);
  await notice.getByRole("button", { name: hu.powerDefence.notice.ok }).tap();
  await expect(notice).toBeHidden();
  await page.getByTestId("pd-part-cable-cu-1.5").tap();

  await buildFirstLight(page, canvas);

  await expect(readout.getByText(hu.powerDefence.readout.unconnected)).toHaveCount(0);
  // 115 W at 230 V is 0,5 A; the total stays hidden: it is the level's prediction.
  await expect(readout.getByTestId("pd-load-l1")).toContainText("0,5");
  await expect(readout).toContainText(hu.powerDefence.readout.total.replace("{{current}}", "?"));
  // breaker 10 + boxes (3 + 3 * 2) + (3 + 3 * 1) + 20 cells of 1,5 mm²
  await expect(readout).toContainText("45 / 80");
  await expect(page.getByTestId("pd-power-on")).toBeEnabled();

  // A cable can be thickened from the panel; the cost follows.
  await page.getByTestId("pd-cable-k1").getByText("2,5 mm²").tap();
  await expect(readout).toContainText("49 / 80");
});
