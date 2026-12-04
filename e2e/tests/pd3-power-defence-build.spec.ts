import { expect, test } from "@playwright/test";
import hu from "../../apps/web/app/i18n/locales/hu/common.json" with { type: "json" };
import { E2E_TEACHER } from "../global-setup";
import { buildFirstLight, logIn, pickPart, tapCell } from "../helpers";

/**
 * PD3 / PD3b / PD3c (docs/POWER_DEFENCE.md §7.4a-b): a level opens with its
 * briefing, then is built with touch only on a phone viewport, from the parts
 * library, with every extra step in a modal. The level is still unreviewed
 * (Q32), so a teacher plays it; students see it once it is reviewed or the
 * admin allows drafts.
 */
test("PD3c: briefing, new-part cards, then a build from the parts library by touch only", async ({ page }) => {
  await logIn(page, E2E_TEACHER.email, E2E_TEACHER.password);
  await page.getByRole("link", { name: new RegExp(hu.home.game.title.replace(/[()]/g, "\\$&")) }).tap();
  await expect(page).toHaveURL(/\/hu\/game\/power-defence$/);
  await page.getByTestId("pd-level-t1-first-light").tap();

  // The briefing: the job spec, the order and today's question.
  await expect(page.getByRole("heading", { name: hu.powerDefence.levels["t1-first-light"].title })).toBeVisible();
  await expect(page.getByTestId("pd-spec")).toContainText("230 V");
  await expect(page.getByTestId("pd-order")).toContainText("3 × Lámpa 115 W");
  await expect(page.getByTestId("pd-question")).toContainText(hu.powerDefence.predict.question["total-current"]);

  // The new parts' cards open at the start of the build; each links to its theory.
  await page.getByTestId("pd-start-build").tap();
  const cards = page.getByRole("dialog").filter({ has: page.getByTestId("pd-part-cards-next") });
  await expect(cards.getByTestId("pd-part-card-mcb")).toContainText(hu.powerDefence.part.mcb.real);
  await expect(cards.getByRole("link", { name: /Elmélet/ })).toBeVisible();
  await cards.getByTestId("pd-part-cards-next").tap();
  await expect(cards.getByTestId("pd-part-card-cable")).toBeVisible();
  await cards.getByRole("button", { name: hu.powerDefence.partCard.skip }).tap();
  await expect(cards).toBeHidden();

  const canvas = page.getByTestId("pd-canvas");
  await expect(canvas).toHaveAttribute("data-cell-size", /\d+/);
  const readout = page.getByTestId("pd-readout");
  await expect(readout).toContainText(hu.powerDefence.readout.nothingPlaced);

  // Taps the rules do not allow explain themselves in a modal: cables never
  // start mid-air, and nothing stands on a crate.
  const notice = page.getByRole("dialog", { name: hu.powerDefence.notice.title });
  await pickPart(page, "wiring", "cable-cu-1.5");
  await tapCell(canvas, 0, 0);
  await expect(notice).toContainText(hu.powerDefence.notice["cable-wrong-start"]);
  await notice.getByRole("button", { name: hu.powerDefence.notice.ok }).tap();
  await expect(notice).toBeHidden();
  await pickPart(page, "lighting", "load-lamp-115");
  await tapCell(canvas, 7, 10);
  await expect(notice).toContainText(hu.powerDefence.notice["cell-blocked"]);
  await notice.getByRole("button", { name: hu.powerDefence.notice.ok }).tap();
  await page.getByTestId("pd-part-load-lamp-115").tap();

  // The next level's parts are in the library already, locked.
  await page.getByTestId("pd-cat-lighting").tap();
  await expect(page.getByTestId("pd-locked-two-way-switch")).toBeDisabled();

  await buildFirstLight(page, canvas);

  await expect(readout.getByText(hu.powerDefence.readout.unconnected)).toHaveCount(0);
  // 115 W at 230 V is 0,5 A; the total stays hidden: it is the level's prediction.
  await expect(readout.getByTestId("pd-load-l1")).toContainText("0,5");
  await expect(readout).toContainText(hu.powerDefence.readout.total.replace("{{current}}", "?"));
  // breaker 10 + boxes (3 + 3 * 2) + (3 + 3 * 1) + 20 cells of 1,5 mm²
  await expect(page.getByTestId("pd-budget")).toContainText("45 / 80");
  await expect(page.getByTestId("pd-inspector")).toContainText(hu.powerDefence.powerOn.ready);
  await expect(page.getByTestId("pd-power-on")).toBeEnabled();

  // A cable can be thickened from the panel; the cost follows.
  await page.getByTestId("pd-cable-k1").getByText("2,5 mm²").tap();
  await expect(page.getByTestId("pd-budget")).toContainText("49 / 80");
});
