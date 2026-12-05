import { expect, test, type Page } from "@playwright/test";
import hu from "../../apps/web/app/i18n/locales/hu/common.json" with { type: "json" };
import { E2E_TEACHER } from "../global-setup";
import { buildFirstLight, logIn, startBuild, typeOnKeypad } from "../helpers";

/**
 * PD-M1 (docs/POWER_DEFENCE.md §7.5), the vertical slice: build a circuit by
 * touch, predict before power-on, get the server's verdict with the worked
 * calculation, and the topic shows progress.
 *
 * t1-first-light is still unreviewed (Q32), so students only see it when the
 * admin allows drafts; until a teacher reviews it, the e2e teacher plays.
 * Their progress builds up over runs, so the test compares before and after.
 */
async function solvedTasks(page: Page, topicId: string): Promise<number> {
  await page.goto("/hu/progress");
  const topic = page.locator(`[data-topic-id="${topicId}"]`);
  if ((await topic.count()) === 0) return 0;
  const text = (await topic.getByText(/Megoldott feladatok: \d+/).textContent()) ?? "";
  return Number(/(\d+)/.exec(text)?.[1] ?? 0);
}

test("PD-M1: build, predict, verdict with worked calculation, progress", async ({ page }) => {
  await logIn(page, E2E_TEACHER.email, E2E_TEACHER.password);
  const before = await solvedTasks(page, "power-and-energy");

  await page.goto("/hu/game/power-defence");
  await page.getByTestId("pd-level-t1-first-light").tap();
  await startBuild(page);
  const canvas = page.getByTestId("pd-canvas");

  // Power-on waits until every load is connected.
  const powerOn = page.getByTestId("pd-power-on");
  await expect(powerOn).toBeDisabled();
  await buildFirstLight(page, canvas);
  await expect(powerOn).toBeEnabled();

  // The prediction: 3 * 115 W + 690 W = 1035 W at 230 V is 4,5 A.
  await powerOn.tap();
  const sheet = page.getByRole("dialog", { name: hu.powerDefence.predict.title });
  await expect(sheet).toContainText(hu.powerDefence.predict.question["total-current"]);
  await typeOnKeypad(sheet, "4,5");
  await sheet.getByTestId("pd-predict-submit").tap();

  // The night comes first (PD4); its own test plays it, this one goes on to the results.
  await expect(page).toHaveURL(/\/hu\/game\/power-defence\/runs\/[0-9a-f-]{36}\/night$/);
  await page.goto(page.url().replace(/\/night$/, ""));
  await expect(page.getByTestId("pd-verdict")).toHaveAttribute("data-verdict", "correct");
  await expect(page.getByTestId("pd-expected")).toContainText("4,5 A");
  const worked = page.getByTestId("pd-worked");
  await expect(worked).toContainText("I = P / (U · cos φ)");
  await expect(worked).toContainText("115 W / (230 V · 1) = 0,5 A");
  await expect(worked).toContainText("= 4,5 A");
  await expect(page.getByTestId("pd-power-on-result")).toContainText(hu.powerDefence.results.allWell);

  // The run is in History, and the design is kept for another try.
  await page.getByRole("link", { name: hu.powerDefence.results.again }).tap();
  await expect(page.getByTestId("pd-readout").getByText(hu.powerDefence.readout.unconnected)).toHaveCount(0);
  await expect(page.getByTestId("pd-power-on")).toBeEnabled();

  await page.goto("/hu/history");
  await expect(page.locator('[data-entry-kind="game"]').first()).toContainText(
    hu.powerDefence.levels["t1-first-light"].title,
  );

  // A correct prediction is a solved task of its topic.
  expect(await solvedTasks(page, "power-and-energy")).toBe(before + 1);
});
