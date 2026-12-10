import { expect, test } from "@playwright/test";
import hu from "../../apps/web/app/i18n/locales/hu/common.json" with { type: "json" };
import { E2E_PLAYER } from "../global-setup";
import { buildFirstLight, logIn, startBuild, tapCell } from "../helpers";

/**
 * PD4 (docs/POWER_DEFENCE.md §7.3): power-on -> night -> results. The night
 * runs in the browser from the run's seed; the player pauses, switches a
 * circuit off and on, sheds a load by tapping it on the map, and at dawn (or
 * when the store falls) the tap log goes to the server, which replays it.
 * The results show the server's night; the night is played once; History
 * shows how it went.
 */
test("PD4: the night after power-on, played by touch, ends in the results and History", async ({ page }) => {
  test.setTimeout(180_000);
  await logIn(page, E2E_PLAYER.email, E2E_PLAYER.password);
  await page.goto("/hu/game/power-defence");
  await page.getByTestId("pd-level-t1-first-light").tap();
  await startBuild(page);
  await buildFirstLight(page, page.getByTestId("pd-canvas"));

  await page.getByTestId("pd-power-on").tap();

  // Power-on goes straight to the night.
  await expect(page).toHaveURL(/\/hu\/game\/power-defence\/runs\/[0-9a-f-]{36}\/night$/);
  const runUrl = page.url().replace(/\/night$/, "");
  const toggle = page.getByTestId("pd-breaker-c1:mcb-toggle");
  await expect(toggle).toBeDisabled();
  await page.getByTestId("pd-night-start").tap();
  await expect(toggle).toBeEnabled();

  // The pause stops the clock.
  const pause = page.getByTestId("pd-night-pause");
  await pause.tap();
  await expect(pause).toHaveAttribute("aria-pressed", "true");
  const time = page.getByTestId("pd-night-time");
  const pausedAt = await time.textContent();
  await page.waitForTimeout(1500);
  await expect(time).toHaveText(pausedAt!);

  // A switch tapped in the pause: circuit 1 off; it stays off after the resume, then back on.
  const breaker = page.getByTestId("pd-breaker-c1:mcb");
  await toggle.tap();
  await expect(breaker).toHaveAttribute("data-state", "off");
  await pause.tap();
  await expect(pause).toHaveAttribute("aria-pressed", "false");
  await expect(breaker).toHaveAttribute("data-state", "off");
  await toggle.tap();
  await expect(breaker).toHaveAttribute("data-state", "on");

  // Shedding a load: tap the lamp in the corner on the map, then switch it back on from the list.
  await tapCell(page.getByTestId("pd-night-map"), 1, 2);
  const lamp = page.getByTestId("pd-night-load-l1");
  await expect(lamp).toHaveText(hu.powerDefence.night.loadOn);
  await lamp.tap();
  await expect(lamp).toHaveText(hu.powerDefence.night.loadOff);

  // Fast forward to the end of the night.
  await page.getByTestId("pd-night-speed").getByText("4×").tap();
  const end = page.getByTestId("pd-night-end");
  await expect(end).toBeVisible({ timeout: 60_000 });
  await end.getByTestId("pd-night-results").tap();

  await expect(page).toHaveURL(new RegExp(`${runUrl.replace(/[/.]/g, "\\$&")}$`));
  const night = page.getByTestId("pd-night-result");
  await expect(night).toContainText(hu.powerDefence.results.night.title);
  const survived = (await night.getByTestId("pd-night-verdict").getAttribute("data-survived")) === "true";
  await expect(night.getByTestId("pd-night-crates-saved")).toContainText(/Megmentett ládák: \d+ \/ 6/);

  // The dawn of the campaign (§7.4c): t1 has one night, so it is won or lost.
  const dawn = page.getByTestId("pd-dawn");
  await expect(dawn).toHaveAttribute("data-status", survived ? "won" : "lost");
  if (survived) await expect(dawn.getByTestId("pd-dawn-income")).toContainText("+");
  else await expect(dawn.getByTestId("pd-next-day")).toHaveText(hu.powerDefence.dawn.retry);

  // A night is played once.
  await page.goto(`${runUrl}/night`);
  await expect(page).toHaveURL(new RegExp(`${runUrl.replace(/[/.]/g, "\\$&")}$`));

  await page.goto("/hu/history");
  // This run's entry (other tests play in parallel as the same teacher).
  const runPath = new URL(runUrl).pathname;
  // The campaign is one entry: won after its only night, or none survived yet.
  await expect(page.locator(`[data-entry-kind="game"][href="${runPath}"]`).getByTestId("history-campaign")).toHaveText(
    survived
      ? hu.history.campaignWon_one.replace("{{count}}", "1")
      : hu.history.campaignNights_other.replace("{{count}}", "0"),
  );
});
