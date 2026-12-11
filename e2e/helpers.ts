import { expect, type Locator, type Page } from "@playwright/test";
import { buildTask, expectedFor, formatNumber, formatQuantity, parseLocaleNumber } from "@elektro/shared";
import hu from "../apps/web/app/i18n/locales/hu/common.json" with { type: "json" };

/** Shared by the milestone tests: touch-only helpers on the phone viewport. */
export const field = (page: Page, label: string) => page.getByRole("textbox", { name: label, exact: true });
export const bottomBar = (page: Page) => page.getByRole("navigation", { name: hu.nav.bottomBar });

export async function logIn(page: Page, email: string, password: string) {
  await page.goto("/hu/login");
  await field(page, hu.auth.login.email).fill(email);
  await field(page, hu.auth.login.password).fill(password);
  await page.getByRole("button", { name: hu.auth.login.submit }).tap();
  await expect(page).toHaveURL(/\/hu$/);
}

export async function logOut(page: Page) {
  await bottomBar(page).getByRole("link", { name: hu.nav.account }).tap();
  await page.getByRole("button", { name: hu.account.logout }).tap();
  await expect(bottomBar(page).getByRole("link", { name: hu.nav.login })).toBeVisible();
}

export async function register(page: Page, name: string, email: string, password: string) {
  await page.goto("/hu/register");
  await field(page, hu.auth.register.name).fill(name);
  await field(page, hu.auth.register.email).fill(email);
  await field(page, hu.auth.register.password).fill(password);
  await page.getByRole("button", { name: hu.auth.register.submit }).tap();
  await expect(page).toHaveURL(/\/hu$/);
}

/** Types a number on the step's on-screen keypad, key by key. */
export async function typeOnKeypad(step: Locator, text: string) {
  const keypad = step.getByRole("group", { name: hu.keypad.label });
  for (const char of text) {
    const key = char === "," ? hu.keypad.decimal : char;
    await keypad.getByRole("button", { name: key, exact: true }).tap();
  }
}

/** Answers the step on screen with a value that is certainly wrong, and checks it. */
export async function answerWrong(page: Page) {
  const step = page.locator('[data-step-state="active"]').first();
  await typeOnKeypad(step, "1");
  await step.getByRole("button", { name: hu.practice.step.check }).tap();
  await expect(step.getByText(hu.practice.step.check)).toBeVisible();
}

/** Solves the task on screen as a careful student would, step by step. */
export async function solveTask(page: Page) {
  const taskElement = page.locator("[data-template-id]");
  const templateId = (await taskElement.getAttribute("data-template-id"))!;
  const seed = Number(await taskElement.getAttribute("data-seed"));
  const task = buildTask(templateId, seed);
  const prior: Record<string, number> = {};

  for (const [index, spec] of task.template.steps.entries()) {
    const step = page.locator(`[data-step-id="${spec.id}"]`);
    await expect(step).toHaveAttribute("data-step-state", "active");
    const expected = expectedFor(task, index, prior);

    if (spec.options) {
      const option = spec.options(task.params).find((item) => item.value === expected)!;
      const label =
        option.label ??
        formatQuantity(option.value, hu.unit[spec.unit as "squareMillimetre"], "hu", {
          maximumSignificantDigits: 4,
        });
      await step.getByText(label, { exact: true }).tap();
      prior[spec.id] = expected;
    } else {
      await expect(step.getByText(/Elfogadott eltérés/)).toBeVisible();
      const typed = formatNumber(expected, "hu", { maximumSignificantDigits: 4, useGrouping: false });
      await typeOnKeypad(step, typed);
      prior[spec.id] = parseLocaleNumber(typed, "hu")!;
    }

    await step.getByRole("button", { name: hu.practice.step.check }).tap();
    await expect(step).toHaveAttribute("data-step-state", "done");
  }
}

/**
 * Taps the centre of a grid cell of the power-defence canvas. The map is
 * bigger than its box on a phone (it pans by scrolling, Q49), so the box is
 * scrolled until the cell is in the middle first.
 */
export async function tapCell(canvas: Locator, x: number, y: number) {
  const size = Number(await canvas.getAttribute("data-cell-size"));
  const at = { x: x * size + size / 2, y: y * size + size / 2 };
  const point = await canvas.evaluate((element, target) => {
    const box = element.parentElement?.parentElement;
    if (box && (box.scrollWidth > box.clientWidth || box.scrollHeight > box.clientHeight)) {
      box.scrollLeft = target.x - box.clientWidth / 2;
      box.scrollTop = target.y - box.clientHeight / 2;
      // The sticky header and footer must not cover the box.
      box.scrollIntoView({ block: "center", inline: "nearest" });
    } else {
      element.scrollIntoView({ block: "center", inline: "nearest" });
    }
    const rect = element.getBoundingClientRect();
    return { x: rect.left + target.x, y: rect.top + target.y };
  }, at);
  await canvas.page().touchscreen.tap(point.x, point.y);
}

/** Build mode, then a part from the library: its category chip, then its tile (tapping it again puts it back). */
export async function pickPart(page: Page, category: string, key: string) {
  await page.getByTestId("pd-mode-build").tap();
  await page.getByTestId(`pd-cat-${category}`).tap();
  await page.getByTestId(`pd-part-${key}`).tap();
  await expect(page.getByTestId(`pd-part-${key}`)).toHaveAttribute("aria-pressed", "true");
}

/**
 * From a level's briefing to its build: "Tervezés indítása", then the new
 * parts' cards, which open once per tab, are skipped.
 */
export async function startBuild(page: Page) {
  await page.getByTestId("pd-start-build").tap();
  await expect(page.getByTestId("pd-canvas")).toHaveAttribute("data-cell-size", /\d+/);
  const cards = page.getByRole("dialog").filter({ has: page.getByTestId("pd-part-cards-next") });
  await cards.getByRole("button", { name: hu.powerDefence.partCard.skip }).tap();
  await expect(cards).toBeHidden();
}

/** Lays a cable with the picked cable tool and confirms the modal with its defaults. */
export async function runCable(page: Page, canvas: Locator, from: [number, number], to: [number, number]) {
  await tapCell(canvas, ...from);
  await expect(page.getByTestId("pd-hint")).toHaveText(hu.powerDefence.build.cableEnd);
  await tapCell(canvas, ...to);
  const modal = page.getByRole("dialog", { name: hu.powerDefence.cableModal.title });
  await modal.getByTestId("pd-cable-place").tap();
  await expect(modal).toBeHidden();
}

/**
 * Wires a junction box (investigate mode, or build mode with the box or no tool) wire by wire: each group
 * of wires is picked and put into a new connector. `groups` lists the wires
 * per connector, e.g. ["k1.L k2.L", "k1.N k2.N"].
 */
export async function wireBox(page: Page, canvas: Locator, cell: [number, number], groups: string[]) {
  await tapCell(canvas, ...cell);
  const modal = page.getByRole("dialog", { name: hu.powerDefence.wiring.title });
  for (const group of groups) {
    for (const wire of group.split(" ")) await modal.getByTestId(`pd-wire-${wire.replace(".", "-")}`).tap();
    await modal.getByTestId("pd-connector-new").tap();
  }
  await modal.getByTestId("pd-wiring-done").tap();
  await expect(modal).toBeHidden();
}

/** Every L together, every N together, every PE together. */
export const straightThrough = (cableIds: string[]) =>
  ["L", "N", "PE"].map((conductor) => cableIds.map((id) => `${id}.${conductor}`).join(" "));

/**
 * Builds t1-first-light from the library: the ordered lamps and heat tower in
 * the corners of the yard, a breaker in the board, two junction boxes, six
 * cables, then the boxes wired wire by wire (x1 straight through unless given).
 */
export async function buildFirstLight(page: Page, canvas: Locator, x1Wiring = straightThrough(["k1", "k2", "k3", "k4"])) {
  await pickPart(page, "lighting", "load-lamp-115");
  await tapCell(canvas, 4, 7);
  await tapCell(canvas, 31, 7);
  await tapCell(canvas, 4, 28);
  await pickPart(page, "turrets", "load-heat-tower-690");
  await tapCell(canvas, 31, 28);

  await pickPart(page, "distribution", "breaker-b10");
  await tapCell(canvas, 16, 19);

  await pickPart(page, "wiring", "box");
  await tapCell(canvas, 19, 28);
  await tapCell(canvas, 19, 7);

  await pickPart(page, "wiring", "cable-cu-1.5");
  await runCable(page, canvas, [16, 19], [19, 28]);
  await runCable(page, canvas, [19, 28], [4, 28]);
  await runCable(page, canvas, [19, 28], [31, 28]);
  await runCable(page, canvas, [19, 28], [19, 7]);
  await runCable(page, canvas, [19, 7], [4, 7]);
  await runCable(page, canvas, [19, 7], [31, 7]);

  await pickPart(page, "wiring", "box");
  await wireBox(page, canvas, [19, 28], x1Wiring);
  await wireBox(page, canvas, [19, 7], straightThrough(["k4", "k5", "k6"]));
}
