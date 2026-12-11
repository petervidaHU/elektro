import { expect, test } from "@playwright/test";
import hu from "../../apps/web/app/i18n/locales/hu/common.json" with { type: "json" };
import { E2E_TEACHER } from "../global-setup";
import { buildFirstLight, logIn, pickPart, runCable, startBuild, tapCell } from "../helpers";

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

  // The briefing: the job spec.
  await expect(page.getByRole("heading", { name: hu.powerDefence.levels["t1-first-light"].title })).toBeVisible();
  await expect(page.getByTestId("pd-spec")).toContainText("230 V");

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
  // No order to fill (Q44): only an empty plan cannot be switched on.
  await expect(page.getByTestId("pd-inspector")).toContainText(hu.powerDefence.powerOn.noLoads);

  // The build starts in investigate mode (Q45): no library, and a tap only
  // tells what is there. Empty ground says nothing.
  await expect(page.getByTestId("pd-mode-investigate")).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByTestId("pd-library")).toBeHidden();
  const info = page.getByRole("dialog");
  await tapCell(canvas, 1, 1);
  await expect(info).toBeHidden();
  await tapCell(canvas, 16, 19);
  await expect(page.getByRole("dialog", { name: hu.powerDefence.info.board })).toBeVisible();
  await page.getByTestId("pd-info-close").tap();
  await expect(info).toBeHidden();

  // Taps the rules do not allow explain themselves in a modal: cables never
  // start mid-air, and nothing stands on a crate.
  const notice = page.getByRole("dialog", { name: hu.powerDefence.notice.title });
  await pickPart(page, "wiring", "cable-cu-1.5");
  await tapCell(canvas, 1, 1);
  await expect(notice).toContainText(hu.powerDefence.notice["cable-wrong-start"]);
  await notice.getByRole("button", { name: hu.powerDefence.notice.ok }).tap();
  await expect(notice).toBeHidden();
  await pickPart(page, "lighting", "load-lamp-115");
  await tapCell(canvas, 25, 16);
  await expect(notice).toContainText(hu.powerDefence.notice["cell-blocked"]);
  await notice.getByRole("button", { name: hu.powerDefence.notice.ok }).tap();
  await page.getByTestId("pd-part-load-lamp-115").tap();

  // The next level's parts are in the library already, locked.
  await page.getByTestId("pd-cat-lighting").tap();
  await expect(page.getByTestId("pd-locked-two-way-switch")).toBeDisabled();

  await buildFirstLight(page, canvas);

  await expect(readout.getByText(hu.powerDefence.readout.unconnected)).toHaveCount(0);
  // 115 W at 230 V is 0,5 A; 3 * 115 W + 690 W = 1035 W is 4,5 A in total.
  await expect(readout.getByTestId("pd-load-l1")).toContainText("0,5");
  await expect(readout).toContainText(hu.powerDefence.readout.total.replace("{{current}}", "4,5 A"));
  // 3 lamps * 15 + tower 45 + breaker 30 + 2 boxes * 9 + 87 m of 1,5 mm² at 1 per metre; connectors are free
  // Day 1 of the campaign (§7.4c): everything is new, paid from the wallet of 360.
  await expect(page.getByTestId("pd-wallet")).toContainText("360");
  await expect(page.getByTestId("pd-today")).toContainText("Ma: 225 új");
  await expect(page.getByTestId("pd-inspector")).toContainText(hu.powerDefence.powerOn.ready);
  await expect(page.getByTestId("pd-power-on")).toBeEnabled();

  // Investigating a placed lamp shows its numbers instead of "cell taken".
  await page.getByTestId("pd-mode-investigate").tap();
  await tapCell(canvas, 4, 7);
  const lamp = page.getByRole("dialog", { name: hu.powerDefence.load.lamp.replace("{{n}}", "1") });
  await expect(lamp).toContainText("115 W");
  await expect(lamp).toContainText("0,5 A");
  await page.getByTestId("pd-info-close").tap();
  await expect(lamp).toBeHidden();

  // A cable can be thickened from the panel; the cost follows.
  await page.getByTestId("pd-cable-k1").getByText("2,5 mm²").tap();
  await expect(page.getByTestId("pd-today")).toContainText("Ma: 237 új");

  // No stock limit, only the budget: two of the strong towers are too much.
  await pickPart(page, "turrets", "load-heat-tower-1000");
  await tapCell(canvas, 10, 1);
  await expect(page.getByTestId("pd-today")).toContainText("Ma: 312 új");
  await tapCell(canvas, 25, 1);
  await expect(page.getByTestId("pd-today")).toContainText("Ma: 387 új");
  await expect(page.getByTestId("pd-inspector")).toContainText(hu.powerDefence.powerOn.overWallet);

  // Destroy mode takes a part away at once; the money comes back.
  await page.getByTestId("pd-mode-destroy").tap();
  await expect(page.getByTestId("pd-library")).toBeHidden();
  await tapCell(canvas, 25, 1);
  await expect(page.getByTestId("pd-today")).toContainText("Ma: 312 új");
  // The board asks which circuit to take out.
  await tapCell(canvas, 16, 19);
  const remove = page.getByRole("dialog", { name: hu.powerDefence.remove.board });
  await expect(remove).toBeVisible();
  await page.getByTestId("pd-remove-c1").tap();
  await expect(remove).toBeHidden();
  // The breaker and its cable from the board are gone and paid back.
  await expect(page.getByTestId("pd-today")).not.toContainText("Ma: 312 új");
});

test("Q46: a tap on a cable puts a junction box into it", async ({ page }) => {
  await logIn(page, E2E_TEACHER.email, E2E_TEACHER.password);
  await page.goto("/hu/game/power-defence/t1-first-light");
  await startBuild(page);
  const canvas = page.getByTestId("pd-canvas");
  await buildFirstLight(page, canvas);
  const budget = page.getByTestId("pd-today");
  await pickPart(page, "lighting", "load-lamp-115");
  await tapCell(canvas, 10, 10);
  await expect(budget).toContainText("Ma: 240 új");

  // Cable tool: the tapped cable becomes the start. Cancelling costs nothing.
  await pickPart(page, "wiring", "cable-cu-1.5");
  await tapCell(canvas, 19, 10);
  await expect(page.getByTestId("pd-hint")).toHaveText(hu.powerDefence.build.cableEnd);
  await page.getByRole("button", { name: hu.powerDefence.build.cancelStart }).tap();
  await expect(budget).toContainText("Ma: 240 új");
  // Laying the branch places the box with it: 3 for the box, 3 cells of cable.
  await runCable(page, canvas, [19, 10], [10, 10]);
  await expect(budget).toContainText("Ma: 258 új");

  // Box tool where two cables share a cell: it asks which one gets the box.
  await pickPart(page, "wiring", "box");
  await tapCell(canvas, 19, 25);
  const branch = page.getByRole("dialog", { name: hu.powerDefence.branch.title });
  await branch.getByTestId("pd-branch-k1").tap();
  await expect(branch).toBeHidden();
  await expect(budget).toContainText("Ma: 267 új");
});
