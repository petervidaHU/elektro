# Power-defence: game design

Status: **design + implementation plan** (design 2026-11-16, plan 2026-12-03).
See the plan's Decisions (Q27); the buildable plan is §7.

> **Standalone, not part of the roadmap** (decided 2026-12-03). This document is
> self-contained: the game's milestones (PD-M1, PD-M2), tasks and open questions
> (Q28–Q46) are tracked here only, not in `ROADMAP.md` or the plan's §4/§5. The
> game does not block and does not wait for the roadmap milestones; only PD8
> (dawn) needs the measurement simulator. All app-wide rules (`CLAUDE.md`:
> electrical correctness, reference-data process, i18n, touch-only, roles) still
> apply. Task IDs in this document use the prefix `PD`.

A practice mode inside the elektro app where the student defends a plot (a
store and its yard against zombies, §7.4b) by planning and running its
electrical installation.
Calculations are not asked as questions: they are the moves. A wrong cable,
breaker or missing RCD shows up as a dark zone, a stalled turret or a hazard.

## 1. Goals and non-goals

**Goals**
- Practise the four exam-relevant skills in one loop: **voltage drop**, **sizing**
  (current-carrying capacity, cross-section), **protection** (MCB, RCD,
  selectivity) and **measuring** (verification before re-energising).
- Consequences that follow real physics, so the game never contradicts the
  calculators.
- Playable on a phone, touch only.

**Non-goals (for now)**
- No multiplayer, leaderboards, in-app purchases or monetization.
- No separate game account or progress system: it uses the app's login and
  topic progress.
- No quiz/exam features (they stay in the separate app).

## 2. Core loop: day → night → dawn

| Phase | Time | What the student does | Skill practised |
| --- | --- | --- | --- |
| **Day: build** | Untimed (pause) | Places the source, distribution board, cables (type, cross-section, length on the grid), MCBs, RCDs and loads (lamps, sensors, turrets) within a budget. Then switches it on | Load demand, design current, voltage drop, cable selection, Ib ≤ In ≤ Iz |
| **Night: defend** | **Real time** | Waves arrive. The circuit is simulated live: loads spike, zombies damage cables. The student reacts with taps: reset a breaker, isolate a damaged circuit, switch a zone to another feed, shed load | Protection under pressure: which device tripped and why; overload vs short circuit vs earth fault |
| **Dawn: verify** | Untimed | Damaged circuits must be measured before reuse, using the simulator's instruments (insulation resistance, PE continuity, loop impedance, RCD test). A circuit put back without a passing check carries a hidden fault into the next night | Initial verification sequence, evaluating measured values, jegyzőkönyv |

Real time applies only to the night. Every decision that needs a calculation is
made in an untimed phase, so the game rewards thinking, not reflexes.

## 3. How electrical behaviour drives the game

| Electrical fact | Game effect |
| --- | --- |
| Voltage drop to a load | Lamps light a smaller radius; turrets fire more slowly. Beyond the permitted ΔU% `[REF DATA]` the load counts as failed |
| Overload (I > In for long enough) | The MCB trips after its time-current behaviour; the zone goes dark |
| Cable undersized for its current (Iz < In) | **Always penalised** (cable damage / fire event), even if nothing tripped. Unsafe designs must never pay off |
| Short circuit from a damaged cable | Instant trip; downstream devices first if selectivity is right, otherwise a larger area goes dark |
| Insulation fault to exposed parts | With an RCD: safe trip. Without: a "hazard" event that costs heavily and ends the night on repeat |
| Supply limit (connection power) | Total demand above it trips the main breaker |

Rules:
- All numbers come from the **calculation engine in `packages/shared`** (the same
  functions the calculators use) and from **verified reference data** only.
  Levels that need unverified tables are hidden from students, like the
  calculators ("Hamarosan").
- Game-only quantities (zombie health, turret damage, budget) are clearly
  separate from electrical quantities and never shown as electrical values.
- Simplifications (e.g. a time step for the trip curve) are documented per level
  and never produce a result that would be wrong in a real installation.

## 4. Components (MVP set first)

| Component | MVP | Electrical model |
| --- | --- | --- |
| Power source / service connection | ✓ | Single-phase 230 V supply with a main breaker; later three-phase |
| Cable | ✓ | Material, cross-section, length → R (`conductor-resistance`), ΔU (`voltage-drop`), Iz `[REF DATA]` |
| MCB | ✓ | In and characteristic; overload and magnetic trip `[REF DATA]` |
| Lamp | ✓ | Fixed power; light radius scales with delivered power |
| Turret | ✓ | Power draw with an inrush spike when firing; fire rate scales with voltage. Fires only at lit targets; each turret type is a real kind of load (§7.4b) |
| Junction box + connectors (WAGO-type) | ✓ (PD3b) | Electrically ideal node; the only place a cable may branch; 3 connectors (L, N, PE) per box, each with enough ports for every cable in the box |
| RCD | later | IΔn; trips on earth fault |
| Sensor | later | Small load; switches lamps/turrets on (control circuits) |
| Distribution sub-board | later | Selectivity between levels |
| Three-phase supply | later | Phase balancing (`phase-balancing`) |

## 5. Level ladder

Each level is tagged with topic IDs, so play counts towards topic progress.

| Tier | Introduces | Topics |
| --- | --- | --- |
| 1 | One circuit, lamps only, P = U·I, Ohm's law | `ohms-law`, `power-and-energy` |
| 2 | Long cable runs; choose the cross-section | `voltage-drop`, `conductor-resistance` |
| 3 | Turrets with inrush; MCB sizing | `overcurrent-protection`, `current-carrying-capacity` |
| 4 | Damaged cables, earth faults; RCD | `rcd-protection`, `shock-protection` |
| 5 | Dawn verification with instruments | `insulation-resistance`, `continuity-of-pe`, `loop-impedance`, `rcd-testing` |
| 6 | Three-phase supply, sub-boards, selectivity | `three-phase-systems`, `distribution-boards` |

## 6. Technical approach

- **Circuit simulation:** a pure-TS solver in `packages/shared` (radial networks
  first: source → board → circuits → loads), built on the existing calculation
  functions. Test-first, like the rest of the engine.
- **Rendering:** PixiJS (Q29) on a canvas in one React Router route,
  client-only. Menus and the results screen stay Mantine.
- **Touch:** snap grid; tap a component, tap a target to connect; large hit areas;
  night actions are single taps on highlighted devices. No drag precision needed.
- **i18n:** all texts via i18next keys, as everywhere else.
- **Persistence:** level results stored per run (power-on outcome, night); the game state itself is client-side for the MVP.
- **Access:** login required, like practice and the simulator.

## 7. Implementation plan

### 7.1 Where every number comes from

The rule in §3 ("all numbers from the engine and verified reference data") is
only buildable if each threshold the game uses has a legitimate source. Each
electrical quantity in a level falls into exactly one of three classes:

| Class | Examples | Source | Gate |
| --- | --- | --- | --- |
| **A. Physics** | I = P/U, conductor R, ΔU, ΔU%, I_k = U₀/Z_s, phase currents | Existing engine functions (`conductorResistance`, `voltageDropFromResistance`, `voltageDropPercentOf`, `calculateShortCircuit`, `powerSinglePhase`, `calculatePhaseLoad`) | none |
| **B. Job spec** | "ΔU to the turret must stay ≤ 3 %", "this breaker trips above 32 A", supply limit, cable lengths | The **level file**, shown to the student as the requirement or device data of *this job*, never as a standard value. Same precedent as the voltage-drop practice templates ("the designer's requirement for that run") and the `tripCurrent_A` input of `short-circuit-current` | Level review (Q32) |
| **C. Standard tables** | Current-carrying capacity Iz, correction factors, permitted ΔU by standard, MCB conventional and instantaneous trip currents, RCD trip times | **Verified reference tables** (plan §2.3), read at level start | Level is "Hamarosan" until every table it needs is verified (reuses `requirementStates`) |

Consequences for the MVP:
- **Tiers 1–2 need class A and B only**, so they can ship without any verified
  table. Tier 2 states the ΔU limit as the job's spec.
- **Tier 3 (MCB sizing, Ib ≤ In ≤ Iz) needs class C**: `current-carrying-capacity`
  (already in `REQUIRED_TABLES`, still empty because of Q26) and a new
  `mcb-trip-characteristics` table (conventional non-tripping/tripping current
  and instantaneous trip range per characteristic). Tier-3 levels are listed but
  locked until those are verified, exactly like `cable-selection`.
- **The "undersized cable is always penalised" rule (§3) depends on Iz**, so it
  starts in tier 3. Tiers 1–2 never offer a cross-section that the level's own
  current range could overload (the level validator checks this, the same
  "2–4 A/mm²" guard the voltage-drop templates use). **Since Q42 the check only
  covers the loads of the reference design** (Q44), not whatever else a player
  buys (Q43, open).
- **Trip model, kept honest:** overload trips only when the current reaches the
  device's tripping current (class B in tiers 1–2, class C from tier 3), after a
  delay stated in the level as a game simplification; instantaneous trip when
  I_k reaches the instantaneous threshold. No made-up curve is ever drawn or
  shown as a characteristic.

### 7.2 Architecture

```
packages/shared/src/game/power-defence/
  circuit.ts      PD1  radial network model + solve() -> per-branch I, ΔU, ΔU%, delivered P, trips
  level.ts        PD2  zod schema for level files, validate() (class-B ranges, solvable, safe options only)
  power-on.ts     PD5  what happens when the design is switched on (overloads, drop limits, wiring faults)
  parts.ts        PD3c the parts catalogue: category and unlock tier per part (game-only, Q36 proposal)
  wiring.ts       Q39  junction-box wiring: which supply conductors each wire carries, faults, load issues
  sim.ts          PD4  deterministic night: startNight(seed), stepNight(state, taps) at a fixed 0,05 s step, runNight(seed, tap log)
apps/api/content/games/power-defence/levels/*.json   PD6  level files (texts are i18n keys)
apps/api   routes/game.ts   PD5  GET levels (+ lock state), POST run (design; seeds the night)
                            PD4  POST run's night (tap log in, server replay, outcome stored once)
apps/web   routes/game-power-defence.tsx (levels), game-level.tsx (briefing), game-build.tsx (build)  PD3/PD3c/PD4  Mantine shell + client-only PixiJS canvas
apps/web   routes/game-night.tsx PD4  the night: fixed-step loop, pause, speed, board panel, load list, event log
apps/web   routes/game-run.tsx   PD5  results screen (power-on outcome, night outcome)
```

- **One source of truth for the physics:** `circuit.ts` only composes existing
  engine functions; it never re-implements a formula. A test asserts that for
  every branch the game's ΔU equals the `voltage-drop` calculator's result for
  the same inputs ("the game never contradicts the calculators").
- **Simulation is pure and seeded** (`practice/rng.ts`): the same design, seed
  and tap log always give the same night. This makes nights testable, replayable
  in History, and checkable on the server later if needed.
- **Fixed time step:** the circuit is re-solved only on events (load change,
  damage, trip, reset), not per frame. Radial networks with ≤ 30 branches solve
  in microseconds, so phones are not a concern.
- **Rendering stays dumb:** PixiJS draws the state `sim.ts` returns and turns taps
  into events. It is loaded with a dynamic `import()` inside the client-only
  game component, so SSR and every other route stay Pixi-free.
- **Grid and touch:** a 36 × 36 yard of **1 m cells** with the store in the
  centre (Q38, Q49; the first yard was 12 × 12 cells of 3 m). The whole yard does not fit a
  phone at a tappable size, so the map has zoom buttons (−, +, whole yard; from
  "the yard fits the width" up to 44 px cells) and pans by swiping its box
  (native scrolling). It opens at 28 px cells on the board. Tap a component
  in the Mantine tray, tap a cell to place; tap a cell, tap another to run a
  cable; cable size and device rating are chosen in a Mantine bottom sheet, not
  on the canvas. No drag, pinch or long-press is required.

### 7.3 Progress and trust

- **The server works out every power-on.** The client posts the level id and the
  full design. The API rebuilds the circuit with the shared solver; the client
  never sends an outcome (same rule as §2.5 of the plan).
- **Game runs do not count towards mastery** (Q41). They go to the `game_runs`
  table (user, level, seed, design JSON, nights survived, penalties, timestamps)
  for History (🎮 entries) and teacher insights only.
- **The server replays the night (PD4).** The seed is drawn by the server at
  power-on. The browser plays the night with the shared `sim.ts` and posts only
  its tap log (each tap with its step); the API replays the log from the stored
  seed and design and stores its own outcome (`game_runs.night`), once per run.
  The client never sends an outcome. The browser knows the seed (it must run the
  same night), so a player could look ahead; the replay only guarantees the
  outcome matches the taps.
- **Access:** login required (like practice). Teachers see students' game runs
  in the existing student detail page.

### 7.4 Tasks and order

Each task is one PR. Sizes: S ≈ 1 day, M ≈ 2–3 days, L ≈ 1 week.

| ID | Task | Depends on | Size | Done when |
| --- | --- | --- | --- | --- |
| PD1 | Radial circuit solver (`circuit.ts`): source → main breaker → circuits → cables → loads; per-branch I, ΔU, ΔU%, delivered P, overload/short-circuit trip decisions from explicit device data. Test-first, first tests from textbook voltage-drop examples plus the calculator-parity test | – | M | Unit tests green; parity test against `calculateVoltageDrop` |
| PD2 | Level format + validator (`level.ts`) and the `mcb-trip-characteristics` key in `REQUIRED_TABLES`; `content:check` also validates level files | PD1 | S | A broken or unsafe level file fails `content:check` |
| PD3c | Look and world refresh (§7.4b, decided with the user 2026-12-04): dark game screens in the board palette, the store yard on the map (store with the board, crates), the turret becomes the heat tower, library with category chips and tile states, new-part cards, briefing screen, inspector. No new physics | PD3b | M | The PD3 acceptance test runs through briefing, cards and build |
| PD3 | Game route, client-only Pixi canvas, grid, build mode with tap-to-place and tap-to-connect, bottom sheet for sizes and ratings, live ΔU readout per load | PD1, PD2 | L | One level can be built with touch only on a phone viewport |
| PD5 | Prediction prompt, `POST /api/game/runs` with server-side check, `game_runs` table + migration, results screen with the worked calculation, History entry | PD1, PD3 | M | Fastify `inject` tests per role; a correct prediction raises topic progress |
| PD4 | Night loop (`sim.ts`): seeded waves, load spikes, cable damage, trips, tap actions (reset, isolate, switch zone); lamp radius and turret rate from delivered power | PD1, PD3 | L | Deterministic sim tests; one night playable end to end |
| PD6 | Content: one map, 5 nights across tiers 1–2 (playable without tables) + tier-3 levels written but locked until tables are verified | PD2, PD4 | M | Levels pass the validator; teacher has checked them (Q32) |
| PD7 | Later: RCD, insulation faults, hazard events (tier 4); needs a verified RCD table | PD4 | M | – |
| PD8 | Later: dawn verification with the simulator's instruments (tier 5) | M5 simulator | M | – |
| PD9 | Later: three-phase supply, sub-boards, selectivity (tier 6) | PD4 | L | – |

**Note (Q41, 2026-12-07):** the prediction built in PD5 was removed again; the
notes below that mention it describe the earlier state.

**Order:** PD1 → PD2 → PD3 → PD5 → PD4 → PD6. The prediction (PD5) comes
before the night (PD4), so after four PRs there is already a **vertical slice**:
build a circuit, predict, get a server-checked verdict and progress. If the
slice does not work for learners, the costly real-time part is not built yet.

**Progress:** PD1 done (2026-12-04): `packages/shared/src/game/power-defence/circuit.ts`,
exported as the `powerDefence` namespace. Simplifications in the MVP solver:
resistive loads (cos φ = 1), load current at nominal voltage, nominal voltage
at the board, short circuit line-to-neutral at the far end of a run with
Z_s = Z_board + Σ 2·R_run.
PD2 done (2026-12-04): `level.ts` (level and design schemas, `checkDesign`,
`buildNetwork`, `checkLevel`, `levelLockState`), the `mcb-trip-characteristics`
table key, and `content:check` validating
`apps/api/content/games/power-defence/levels/*.json`. A design is circuits
(each with a breaker option) plus cable runs given as grid waypoints, fed from
a circuit at the board or from the far end of another run; a load is connected
to the run that ends on its cell. No level file ships yet (PD6): the tier-1–2
breaker device data (overload and instant trip currents) must come from the
user or a teacher, not be invented (resolved by Q32: pre-filled, listed under
`verify`, teacher-reviewed).
PD3 done (2026-12-04): routes `/:locale/game/power-defence` (level list, login
only; locked levels show "Hamarosan", staff see the missing tables) and
`/:locale/game/power-defence/:levelId` (build mode); API
`GET /api/game/power-defence/levels[/:levelId]`; first level
`t1-first-light` (tier 1, unreviewed). Build mode: tap the board or a cable end,
tap a target cell (one turn, along the row first), choose circuit, breaker and
cross-section in a bottom sheet. The live readout uses the shared engine and
shows `?` for the value the level asks the student to predict, so the readout
never gives the prediction away. Acceptance: `e2e/tests/pd3-power-defence-build.spec.ts`.
PD5 done (2026-12-04): `prediction.ts` (`designReadiness`, `expectedPrediction`
with the worked calculation taken step by step from the solver, `checkPrediction`
with the practice tolerances: ±1 % for currents and volts, ±0,05 percentage
points for ΔU%; "close" counts as wrong, `powerOnSummary`). Each prediction
quantity counts towards one topic (`PREDICTION_TOPIC`: currents →
`power-and-energy`, drops → `voltage-drop`), and a level must list that topic
(`checkLevel`: `prediction-topic-missing`). API `POST /api/game/runs` (any
signed-in user, on a level they may open; design + number in, verdict out;
`GAME_DESIGN_NOT_READY` unless every load is connected within budget) and
`GET /api/game/runs/:runId` (the player, or teachers and admins); table
`game_runs` (migration `0014_pd5_game_runs`, with the PD4 columns seed, nights
survived and penalties still empty). The verdict and worked calculation are
stored with the run, so later level edits never change History. Web: power-on
button and prediction sheet with the on-screen keypad, results screen
`/:locale/game/power-defence/runs/:runId`, 🎮 entries in History (also in the
teacher's student detail); the design is kept in the tab's sessionStorage when
going back to the level. Acceptance (PD-M1):
`e2e/tests/pd5-power-defence-prediction.spec.ts`. It plays as the e2e teacher
while `t1-first-light` is unreviewed (Q32); switch it to a registered student
once a teacher has reviewed the level.
PD3b done (2026-12-04, §7.4a, Q33): new level and design format in `level.ts`
(board with breaker slots, load options + inventory, zones, junction boxes with
connector options; `designReadiness` now also checks placed inventory and
covered zones), `t1-first-light` rebuilt for it (3 lamps + 1 turret, 4 zones,
reference design with two boxes). Web: parts library strip above the map
(`parts-library.tsx`), `GameModal` (full screen on phones) for the cable
settings, the connector choice, refused taps and the prediction. The canvas
renders on change only (no 60 fps ticker). Acceptance:
`e2e/tests/pd3-power-defence-build.spec.ts` (rewritten) and PD-M1.
PD3c done (2026-12-04, §7.4b): level format adds `structures` (exactly one
store around the board), `crates` and `newParts`; loads and
boxes never stand on a structure or a crate (`cell-blocked`), cables may cross
them. The load kind `turret` became `heat-tower` (a heating resistor, so the
resistive solver fits it); a defend zone takes any turret kind. `parts.ts`
holds the catalogue with the proposed unlock order (Q36 still open). Web: the
game screens use Mantine's dark scheme scoped to the game, tuned to the board
palette (`game-theme.tsx`); the map draws the yard in the night palette, live
cables and powered loads glow with additive blending; the library has category
chips and tiles (available, selected, new, used up, locked with the next
level's parts); each new part gets a card at the start of the build (game role,
real wiring, level data, theory link), also reachable with "Mi ez?"; the level
opens with a briefing (`/:levelId`), the build moved to `/:levelId/build`, and an
inspector lists what keeps power-on locked. Map taps are read from the canvas's
own click, so a modal opened by a tap never receives the browser's following
click. Not in this step: the night forecast, crates as tomorrow's budget, and
every part beyond tier 1 (switch, structures as placeable parts) wait for
their PD tasks.

PD4 done (2026-12-05, Q40): the night, built on the user's request before the
student checkpoint below. Shared: `sim.ts` (pure, seeded, fixed 0,05 s step;
zombies walk the grid by breadth-first search around structures and crates;
walkers carry crates off after the level's carry time, then attack the store;
cable biters bite an exposed cable cell, which becomes an L–N short circuit at
that point of the cable (`solveCircuit` takes a fault position); the circuit is
re-solved only on events; instant trips at once, overload trips after the
level's delay; lamps light a radius scaled by √(delivered power share); heat
towers burn the nearest lit zombie in range at a rate scaled by the share), a
`night` block in the level format (duration, overload delay, store health,
zombie data, waves, lamp and turret numbers; all game-only) and
`nightLogSchema`. `t1-first-light` got a 90 s night with three waves and two
biters, and a reference design that holds it (two circuits: three lamps around
the store through one box, the heat tower on its own). API: power-on seeds the
run and returns `night: true`; `POST /api/game/runs/:runId/night` (the player
only, 409 `GAME_NIGHT_DONE` / `GAME_NO_NIGHT`), migration `0015` adds
`game_runs.night`; `GET /api/game/runs/:runId` returns the seed, the stored
night and the playable level. Web: after the prediction the player goes to
`/:locale/game/power-defence/runs/:runId/night`, starts the night, can pause,
speed up (1×/2×/4×), switch the main breaker or a circuit off and on (reset
after a trip), switch a load off and on (on the map or in the list), and reads
an event log; at the end the tap log is posted and the results show the night
(survived or not, crates saved, store, zombies burnt, trips, bitten cables);
History shows a night badge. A tap in the pause waits for the next step.
Acceptance: `e2e/tests/pd4-power-defence-night.spec.ts`; the power-defence
tests other than PD-M1 play as a second e2e teacher (`E2E_PLAYER`) so PD-M1's
progress count is not raced. Not in this step: several nights in a row and
crates as tomorrow's budget, dawn verification (PD8), zone feed switching.

**Checkpoint after the slice:** let one or two students play the slice on a
phone and watch whether they calculate or guess. Only then build PD4. (PD4 was
built before this checkpoint on the user's request; the checkpoint still
applies before PD6 content.)

**Estimate:** MVP (PD1–PD6) ≈ 4–5 weeks of focused work; the vertical slice
(PD1, PD2, PD3, PD5) ≈ 2–2½ weeks.

### 7.4a Build mode v2: parts library and modals (PD3b)

Decided with the user on 2026-12-04 (Q33), after playing the slice:

- **Free placement, no fixed sites.** The player places loads anywhere on free
  cells, so placement changes the cable lengths and therefore the numbers. There
  are no stock limits (Q42) and no client's order (Q44): power-on needs at least
  one load, and every placed load connected. **No required
  areas (Q38):** the level marks no zones; where to light and where to defend
  the store is the player's decision, as in a base-defence game, and the night
  (PD4) shows whether it worked.
- **Parts library.** A tray above the map with every part the level offers:
  loads (with their price), cables (per cross-section), breakers (placed
  into the board, which has a fixed number of slots: one slot per circuit),
  junction boxes. In build mode pick a part, then tap the map; removing is the
  destroy mode (Q45). Connectors
  are not in the library: they are free and unlimited (Q39).
- **Realistic wiring rule.** A cable starts at the board (on a circuit) or at a
  junction box, and ends at a junction box or a load. Branches are made only
  in junction boxes.
- **Boxes are wired wire by wire (Q39).** Tapping a box (no tool, or the box
  tool) opens its wiring: every cable in the box with its L, N and PE wires.
  The player picks wires, then puts them into an existing connector or a new
  one; a tap takes a wire out again. A new box is empty, so nothing passes on
  until it is wired. Connectors (WAGO-type) are free, unlimited and take any
  number of wires; they are modelled as ideal (no resistance, no rated
  current) until a verified source for their data exists.
- **Wrong wiring is not refused or flagged while building (Q39).** Its
  consequence shows at power-on (`wiring.ts`, results screen): L and N in one
  connector is a short circuit, L and PE a fault through the protective
  conductor, both at the far end of the feeding cable, with the fault current
  and the breakers it trips instantly from the solver (or "not cleared"); N
  and PE joined, swapped L and N, current returning through PE, a missing or
  live PE, and a load with L but no way back are reported per load; loads the
  wiring does not feed stay dark and draw nothing. The reference design of a level must be
  wired without any of these.
- **Modals** (full-screen on phones) for every extra step, user input,
  validation and question: the settings after laying a cable (circuit,
  cross-section), the box wiring, and a notice when a tap is not allowed. Live design problems stay
  in the readout.
- **Later (Q33 follow-up):** further electrician materials (switches, sockets,
  conduit, cable clips) once their game role is decided. Proposed roles: §7.4b.

### 7.4b Game world and visual design (design canvas, Q34–Q37)

Worked out with the user on 2026-12-04 on a design canvas (private claude.ai
design artifact: <https://claude.ai/artifact/9mHbAa1g4FS6SVkaXBzyRa>). It is
a **design direction, not built yet**. Each part becomes a PD task when it is
picked up. The rule above all of it: **the story and the turret weapons are
fiction; sources, cables, boards, breakers, connectors and lighting behave as
they do on a real job.**

**What the player defends (Q28 update).** The store ("Villanybolt") and its yard.
- **Stock:** crates are the stock. Crates still standing at dawn become the next
  day's budget, a game-only quantity (§3).
- **Structures:** the store and the crates (from level 1; walls and fences were removed, Q48); the warehouse with shelves,
  the gate and sandbags (level 2); the container, the motorised shutter and the
  loading dock (level 3).
- **Structures have no electrical meaning**, except where a part is a load (the
  shutter and gate motors) or a protection for cables (below).
- **Cable routing:** a cable in conduit on a wall, or buried, cannot be damaged.
  A loose cable across the yard is what cable biters attack.

**Sources.**
- **Grid:** a single-phase service connection with a meter and a main fuse.
- **Generator:** a backup generator that may connect **only through an
  interlocked changeover switch**, so it can never feed back into the grid.
- **Later (level 6):** battery storage and PV with an inverter.
- **Grid failure:** a night event. Until the player switches to the generator,
  only the emergency lighting stays on.

**Lighting is the turrets' eyes (Q34).**
- **Vision:** a turret fires only at zombies standing in light. Most turrets have
  no lamp of their own, so lighting design is the core of the build phase.
- **Voltage drop:** the lit radius follows delivered power (§3), so voltage drop
  shrinks the area the turrets can see.
- **Zombies in the dark:** they are drawn as faint outlines. The player sees
  them; the turrets don't.
- **Lighting parts:**
  - a single-pole switch, which must break L;
  - two-way switching;
  - a motion sensor (L in, N, switched L to the lamp);
  - a twilight switch;
  - emergency lighting with its own battery (duration from reference data, never
    invented);
  - a floodlight.
- **Separate circuits:** lighting on its own circuits stays on when a turret
  circuit trips, and is not dimmed by turret inrush.
- **Topics:** `lighting-circuits` and `public-lighting`.

**Wiring rules the game enforces.** A forbidden step is refused; a design that
breaks a rule is flagged as a design error.
- Branching is allowed only in junction boxes (§7.4a).
- A connector joins only wires of the same role (L with L, N with N, PE with
  PE); a wrong join is the player's to make and shows at power-on (Q39).
- A switch is placed in L. A switch wired into N is refused, because the lamp
  would go dark but stay live.
- PE is never switched or interrupted, by a switch or an MCB.
- After the PEN split at the board, N and PE are never joined again.
- The generator connects only through the changeover switch.
- An outdoor socket needs RCD protection (level 4).
- An electric fence works only through a certified fence energiser, never straight
  from the mains.
- A short circuit trips instantly and an overload trips with a delay. The event
  log always says which one happened, and that a broken lamp is an open circuit,
  not a short circuit.
- A circuit damaged at night must be measured at dawn before it is switched back
  on (§2).

**Turrets are real kinds of load (Q36).** Each unlocks in the level that teaches
its load type.

| Turret | Real load | Level | Teaches |
| --- | --- | --- | --- |
| Hőtorony (heat tower) | Heating resistor: resistive, I = P/U, no inrush (matches the PD1 solver's resistive loads) | 1 | Ohm's law, power, cross-section |
| Motoros ágyú (motor cannon) | Motor with inrush at every start | 3 | MCB sizing, Ib ≤ In ≤ Iz |
| Vakító reflektor (dazzler) | Floodlight on a lighting circuit; the only turret with its own light, a narrow cone | 3 | `lighting-circuits` |
| Háromfázisú ágyú (three-phase cannon) | Three-phase motor | 6 | `three-phase-systems` |

**Zombies each punish a real mistake (Q36).** All are red squares (game-only
numbers in the level file).

| Zombie | Attacks | Counter |
| --- | --- | --- |
| Sétáló (walker) | The store | Any lit firing area |
| Futó (runner) | The shortest path | A long, lit approach; fences |
| Falbontó (wall breaker) | Walls and gates | Motor cannons on a correctly sized MCB |
| Raj (swarm) | Everything at once | Heat towers (high, steady current) |
| Kábelharapó (cable biter) | Loose cables: short circuits, and earth faults from level 4 | Conduit, routing on walls, RCD |
| Ládatolvaj (crate thief) | The crates | A lit warehouse door and gate |
| Fénytörő (light smasher) | Lamps | Two lamps per area, separate lighting circuits |
| Árnyjáró (shadow walker) | The store, through darkness only | Lighting with no gaps, motion sensors |

**The parts library grows by level (Q36).**
- **Layout:** category chips (structures, sources, distribution, cables and
  connectors, lighting, turrets, measuring), with tiles in five states:
  available, selected, new, used up, and locked (showing the unlock level).
- **New-part card:** each new part gets a card at level start, showing its game
  role, its real wiring and its level data, with a link to the matching theory
  lesson.
- **Unlock order** (a proposal, following the tiers in §5):

| Level | Unlocks |
| --- | --- |
| 1 | Service connection, board, MCB, 3×1,5 mm² cable, junction box, 3-port connectors, lamp, switch, heat tower, store, crates |
| 2 | 3×2,5 mm² cable, 5-port connectors, two-way switching, warehouse, gate, sandbags |
| 3 | Motion sensor, twilight switch, floodlight, generator with changeover switch, motor cannon, motorised shutter and gate, container, loading dock |
| 4 | RCD, outdoor socket, portable floodlight, emergency lighting, electric fence |
| 5 | Measuring instruments, lockout padlock |
| 6 | Three-phase supply, sub-board, PV with inverter, battery storage, three-phase cannon |

**Screens (Q35).**
1. **Briefing:** the customer's request, the job spec as class-B values, the
   parts order, the night forecast and the new parts.
2. **Build:** the library, the map and an inspector with design errors.
3. **Night:** board, event log and yard controls; the board close-up opens from
   here.
4. **Results:** what happened at power-on, the crates saved and tomorrow's
   budget.
5. **Dawn:** safe isolation, inspection and repair, then measurements and the
   measurement report (PD8).

**Visual language.**
- **Palette and shapes:**
  - only powered things glow;
  - squares attack, circles defend, rectangles carry power;
  - structures are grey; stock is rounded tan crates;
  - red is for zombies only, and a tripped breaker is amber;
  - conductor colours are real (L brown, N blue, PE green-yellow) and shown only
    in close-ups.
- **Pixi:**
  - use the 2D canvas renderer (`preference: "canvas"`): with WebGL the map was
    left unpainted after the page scrolled (fixed 2026-12-07). `ParticleContainer`
    needs WebGL, so that has to be checked again before swarms use it;
  - draw with `Graphics` only;
  - make the glow with additive blending;
  - use a `ParticleContainer` for swarms;
  - run the ticker only at night.

**Not verified yet:**
- The real-world statements on this page and in part and event texts must be
  checked by a teacher before they reach students, like job-spec values (Q32).
  They are listed as Q37.
- No number on the canvas is a standard value: every one of them is a
  placeholder for level data or reference data.

### 7.4c Campaign: several nights with a growing economy (PD10, Q47)

**Problem (found 2026-12-10).** A level is one night today. After a survived
night, "again" starts the same night from scratch with the same budget (120),
so nothing grows: no money to spend, no stronger enemy, no reason to extend the
installation. The crates "become tomorrow's budget" idea (§7.4b) was never
built.

**Decided (Q47, 2026-12-10).** A level becomes a
**campaign of N nights on the same yard**. The installation stays from one day
to the next and the player extends it; the money earned at night pays for the
extension; each night is stronger than the one before. Enemy strength and income
are tuned **together** in the level file, and a balance check (below) shows they
stay in step.

#### The day–night cycle

```
Day 1: build with the start budget -> power-on -> Night 1 -> Dawn: income
Day 2: the yard as it was + wallet -> extend / repair -> power-on -> Night 2 -> Dawn
...
Night N survived -> campaign won     Store falls on night n -> retry night n or restart
```

- **The installation persists.** Day n+1 opens with the design that was
  switched on for night n. Breakers are reset at dawn; the store is repaired
  for free (a game simplification, so one bad night does not start a downward
  spiral).
- **Bitten cables stay damaged.** A cable bitten at night is marked damaged at
  dawn, and power-on stays locked while it is connected. The player replaces it
  (pays the cable again) or removes it. This is the honest stand-in for PD8:
  a damaged circuit is never put back as it was. When PD8 arrives, measuring at
  dawn replaces the plain replacement.
- **Lost crates are lost** for the rest of the campaign; saved crates stay
  and pay again every dawn.

#### Economy (all game-only numbers, §3)

```
wallet(day 1)   = startBudget
income(night n) = nightPay + cratesSaved × crateValue + (no overload trip all night ? cleanBonus : 0)
wallet(day n+1) = wallet(day n) − spent(day n) + refunds(day n) + income(night n)
```

- **Spent** counts only parts that are new today. A part bought and removed on
  the same day is an undo (full refund); removing a part from an earlier day
  refunds `refundRate` (proposed 50 %) of its price.
- **Unspent money carries over.** Saving for a big tower is a valid choice.
- **The clean-night bonus** pays only for nights without an **overload** trip.
  Short-circuit trips from bites do not lose it: those trips are the protection
  working correctly, and the game must never teach that a trip is a failure of
  the breaker. An overload trip means the design did not keep Ib ≤ In.
- **Physics is the ceiling, not money.** Income is set so that around the last
  night the reference design uses roughly 70–85 % of the supply (main breaker
  25 A ≈ 5,7 kW in tier 1). From then on, the limit the player hits is
  electrical (main breaker, circuit loading, voltage drop on long runs), not the
  wallet. That is where the late nights teach.

#### Keeping enemies and money in step

Two measures, both computed by the balance tool:

- **Threat of night n**, T(n) = Σ zombie health. Speed and kind are tuned in the
  waves; T(n) is the headline number.
- **Defence the reference design buys**, D(n) = Σ turret damage per second,
  counting only turrets that sit in light.

Design rules:

1. T(n+1) / T(n) ≈ **1,2–1,3** (each night clearly harder, never a cliff).
2. **Income ≈ 1,1–1,3 × the price of what the reference design adds for the next
   night.** That leaves room for mistakes, but not enough money to buy
   everything twice.
3. **The night-n reference design must lose (or nearly lose) night n+1** when
   left unchanged. Otherwise the night brings nothing new.
4. **The cheapest sensible design survives night 1 with margin.** That is
   today's reference design: 69 of the 120 budget.

**First tier-1 campaign, `t1-first-light`, 5 nights.** These are starting
values; the balance tool tunes them.

| Night | Waves (walkers W / biters B) | T(n) | Growth | Length | New pressure |
| --- | --- | --- | --- | --- | --- |
| 1 | 3 W, 4 W, 5 W; 2 B | 132 | – | 90 s | Today's night |
| 2 | 4 W, 5 W, 7 W; 2 B | 172 | +30 % | 90 s | A second tower is needed |
| 3 | 5 W, 6 W, 8 W; 3 B | 208 | +21 % | 90 s | More biters: cable routing matters |
| 4 | 6 W, 7 W, 9 W; 4 B | 244 | +17 % | 100 s | Attacks from two sides at once |
| 5 | 6 W, 8 W, 10 W, 6 W; 5 B | 330 | +35 % | 120 s | Final night: near the main breaker's limit |

Proposed economy: startBudget 120, nightPay 25, crateValue 5 (6 crates, so at
most 30), cleanBonus 10, refundRate 0,5. A good night earns about 55–65; a weak
one at least 25. The cheapest useful extension (a 1000 W tower on its own
circuit, with a lamp and cable) costs about 45–55.

#### Level format changes

- `night` becomes `nights: Night[]`, one entry per night, so each night has its
  own waves and length. The zombie and turret data may stay shared.
  `nightContext` already takes the night as an argument, so `sim.ts` hardly
  changes.
- A new `economy` block holds `startBudget`, `nightPay`, `crateValue`,
  `cleanBonus` and `refundRate`; it replaces `budget`.
- `referenceDesign` becomes `referenceCampaign: Design[]`: one design per day.
  Each day's design keeps the previous one (the parts can be added to or
  removed).
- `checkLevel` adds the balance checks:
  - every reference day is affordable from the reference wallet (with the
    income from the reference nights);
  - every reference night is survived on a fixed set of seeds, played by a
    scripted "careful player" (below);
  - rule 3 above is reported as a warning.

#### Persistence and trust (same rules as §7.3)

- A new table, `game_campaigns`, stores the user, the level, the status
  (`active`, `won` or `lost`), the current night, the wallet, the owned design
  and the damaged cable ids. `game_runs` gets `campaign_id` and `night_index`:
  one run per night played, retries included.
- **The server owns the wallet.** At power-on the client sends the day's
  design. The server compares it with the owned design, works out what was
  spent and refunded, and refuses with `GAME_OVER_BUDGET` above the wallet. It
  then seeds night n with `nights[n]`. After the night it replays the tap log,
  computes the income and stores the new wallet. The client never sends money.
- **Losing a night:** the player can retry night n from that day's morning
  (the same wallet and design, a new seed) or restart the campaign. Retries are
  counted and shown to the teacher.
- **History** shows one 🎮 entry per campaign: nights survived out of N, plus
  the retries.

#### Screens

- **Build:** a wallet (*Pénztárca*) instead of the budget, and "today's
  spending". Parts from earlier days are drawn as owned. Destroy mode shows the
  refund. Damaged cables are amber with a "replace" action. The header shows
  "2. éjszaka / 5".
- **Dawn / results:** the night's outcome, then the income line by line
  (night pay, crates × value, clean bonus) and the new wallet. The button
  "Következő nap" opens the build for the next day. The forecast for the next
  night (which zombies and how many waves) shows on the briefing and the dawn
  screen.

#### Tasks

| ID | Task | Depends on | Size | Done when |
| --- | --- | --- | --- | --- |
| PD10a | `campaign.ts` (shared, test-first): day cost against the owned design, refunds, income from a `NightOutcome`, damaged cables, a power-on issue for a connected damaged cable | PD4 | M | Unit tests for the wallet arithmetic, refunds and damage carry-over |
| PD10b | Level format: `nights[]`, `economy`, `referenceCampaign`; balance checks in `checkLevel`; the balance report script (`npm run game:balance -- <levelId>`), which prints T(n), D(n), wallet, spent, income, store health and crates per night over several seeds | PD10a | M | A level that breaks rules 1–4 fails `content:check` (rule 3 warns) |
| PD10c | API and DB: `game_campaigns` migration, the start / power-on night n / post night / retry routes, the server-side wallet | PD10a, PD10b | M | Fastify `inject` tests: an over-wallet design is refused, income matches the replay, only the player may post |
| PD10d | Web: wallet, owned parts, refunds, damaged cables, the dawn screen with the income, the next-day flow | PD10c | M | – |
| PD10e | Content: the 5-night `t1-first-light`, tuned with the balance report; e2e test: survive night 1, check the wallet grew by the income, buy one part, start night 2 | PD10d | S | The balance report is within rules 1–4; the e2e test is green on a phone viewport |

**Progress:** PD10a done (2026-12-10): `packages/shared/src/game/power-defence/campaign.ts`
(`economySchema`, `startCampaign`, `partPrices`, `dayCost`, `damagedCableIssues`,
`nightIncome`, `afterNight`). A part counts as owned when its id and everything
that set its price or place are unchanged (a cable's route compared cell by
cell); rewiring a box's connectors is free; a changed part is removed and
bought again. Refunds are rounded down per part. `afterNight` throws if the
design costs more than the wallet or the night has not ended; the server
checks both first (PD10c). The economy is passed in as an argument until
PD10b adds it to the level format.

PD10b done (2026-12-10): level format `night` (rules shared by every night:
zombies, turrets, lamp, store health, overload delay) + `nights[]` (length and
waves per night), `economy` (replaces `budget`; `checkDesign`'s over-budget
compares with `startBudget` until PD10c brings the wallet), `referenceCampaign`
(one design per night; `checkLevel` checks each day, only day 1 against the
start budget, `reference-campaign-length`). `nightContext(level, design,
{ night, crates })` plays any night with the crates left; it accepts a design
above the start budget. `balance.ts`: `threatOf`, `balanceReport`,
`checkBalance` with the limits threat ×1,1–1,5 per night and income ×1,0–1,6
of the next day's extension (`BALANCE_LIMITS`), seeds 1–5. The reference nights
are played by a **careful player** (`carefulPlayer`): every 2 s it switches a
circuit with a bitten cable off, resets other tripped circuits and turns the
main breaker back on, nothing more. A no-tap run was not a fair test, because a
bite also trips the main breaker and the yard stays dark. A bitten cable the
next reference day keeps is paid again. `content:check` runs the balance (not
the server start); `npm run game:balance [-- <levelId>]` prints the report.
`t1-first-light` now has the economy 120 / 25 / 5 / 10 / 0,5 and still one
night. Its reference design lost night 1 on one seed, because one bite on the
single lamp circuit darkened every lamp. The east lamp (l3) now has its own
circuit (c3), routed under the store and a crate. The reference costs 77 of
120 and holds every seed (store ≥ 116 of 150).
PD10c done (2026-12-11): table `game_campaigns` (status `active` / `won` /
`abandoned`, `day` = the morning as a `CampaignDay`, `retries`; at most one
active campaign per user and level) and `game_runs.campaign_id` +
`night_index`, migration `0016_pd10c_game_campaigns`. Routes:
`POST /api/game/campaigns` (start; abandons the active one on that level; 409
`GAME_NO_NIGHT` for a level without nights), `GET /api/game/campaigns/:id` (the
player, or teachers and admins: the campaign, the owned design, the crates
left, the playable level), `activeCampaignId` on the level detail.
`POST /api/game/runs` with `campaignId` checks the design against the server's
wallet (`GAME_OVER_BUDGET`, not the start budget), refuses a bitten cable kept
as it was (`GAME_CABLE_DAMAGED`) and a won or abandoned campaign
(`GAME_CAMPAIGN_DONE`), and seeds that campaign night. The night route replays
it with the crates left, then stores the night and the next morning in one
transaction, only if the campaign is still at that night
(`GAME_CAMPAIGN_STALE` otherwise). A lost night keeps the morning and counts a
retry; a won campaign keeps the last dawn (final wallet). It answers with the
outcome, the income, the day's cost and the campaign. `buildNetwork` no longer
checks the budget: money is checked by readiness or the wallet, never by the
solver. Without `campaignId` the single-night flow works as before, until
PD10d switches the screens over. History per campaign is left to PD10d.
PD10d done (2026-12-11): a level with nights is played as a campaign. The
briefing has "Új játék" (starts one; "Újrakezdés az 1. éjszakától" when one
is active) and "Folytatás · n. éjszaka / N"; it shows the start wallet and the
number of nights. The build (`/:levelId/build?campaign=<id>`) starts from the
design owned and the crates left, and shows the wallet and today's spending
(new parts − refunds, what is left). Over the wallet and bitten cables lock
power-on. A bitten cable is amber on the map; its "Csere" in the inspector
relays it with a new id that is never one of the owned design's
(`relayCable`), paid again. The night plays the campaign night with the
crates left; it goes to the results once the campaign has moved past it.
Each night stores its campaign result with the run (`night.campaign`: status,
income, the day's cost, the wallet). The results show the dawn: the income
line by line, the day's cost, the wallet, then "Következő nap", "Újrapróbálom
ezt az éjszakát" or the win. History shows a campaign as one entry
(`gameHistoryEntries`: its latest run, nights survived, won, retries). A
level without nights keeps the single build → night flow. Owned parts are not
drawn differently yet; the refund shows in today's spending.
**Before PD10e:** the tier-1–2 cable guard (4 A/mm², Q43) adds up every load
of the biggest reference day as if it were on one circuit. A reference that
grows over five nights will soon exceed it for 1,5 mm², so Q43 needs an answer
first (proposal: count per circuit).

**Order:** PD10a → PD10b → PD10c → PD10d → PD10e. PD10a + PD10b are already
useful on their own: the balance report shows whether the numbers work before
any UI exists.

### 7.5 Acceptance tests

- **PD-M1, slice (PD1, PD2, PD3, PD5):** a student opens the game on a phone viewport, builds a
  circuit with a lamp and a turret by touch only, switches it on, sees what
  happened at power-on, and the run appears in History.
- **PD-M2, MVP (PD4, PD6):** the same, then survives a night (resetting a tripped breaker by
  tap), and the run appears in History. A tier-3 level shows "Hamarosan" while
  its tables are unverified.

### 7.6 Main risks to viability

| Risk | Mitigation in this plan |
| --- | --- |
| Tables stay empty (Q26), so tier 3+ never unlocks | Tiers 1–2 are useful without tables; the locked tier-3 cards show teachers exactly which tables are missing |
| PixiJS + React Router SSR friction | Client-only dynamic import inside one route; Pixi is a renderer only, all state is our pure TS |
| Real-time night is the most expensive and least certain part | Built last, after the slice has been tried by real students |
| A game simplification teaches something false | Class A/B/C rule (§7.1); every simplification is written in the level file and reviewed (Q32) |
| Balancing eats time | Game-only numbers (zombie HP, turret damage, budget) live in level files; no new code for new levels |

## 8. Strengths and risks

**Strengths:** consequences make the formulas stick; one loop covers all four
skills; scales from Ohm's law to selectivity; reuses the engine, the reference
data and the simulator.

**Risks and mitigations**
- *Trial and error instead of calculation:* accepted since Q41; the results
  screen names what went wrong at power-on, and calculation is practised in the
  practice module.
- *Teaching unsafe habits:* unsafe designs are always penalised (§3); values
  only from verified reference data.
- *Fiddly wiring on phones:* snap grid, tap-to-connect, no free drawing.
- *Scope creep / balancing effort:* MVP limited to tiers 1–3 and one map; new
  content is mainly level JSON, not code.

## 9. Decisions and open questions

| # | Question | Status |
| - | --- | --- |
| Q28 | Theme: warehouse vs. zombies, or something milder? | **Decided 2026-11-16:** zombies for now; may change later. **Updated 2026-12-04:** zombies attack a store ("Villanybolt") and its yard; crates of stock saved at dawn become the next day's budget (§7.4b) |
| Q29 | Rendering library | **Decided 2026-11-16:** **PixiJS** (renderer only); the game loop and state are our own code |
| Q30 | Does game play count towards mastery, or only towards "started/practising"? | **Closed 2026-12-07 by Q41:** game play does not count towards topic progress |
| Q31 | Is the game scheduled on the roadmap (after the simulator)? | **Decided 2026-12-03:** no, it is a standalone track with its own milestones (PD-M1, PD-M2); only PD8 waits for the simulator |
| Q32 | Who checks a level's job-spec values (class B, §7.1) before students see it? | **Decided 2026-12-04:** Claude pre-fills the job-spec values (e.g. breaker trip currents from the B characteristic of MSZ EN 60898-1) and lists each one in the level file's `verify` array. A level with open `verify` items is **unreviewed**: teachers and admins always see it, students only when the admin allows unapproved drafts. A teacher removes each item after checking it against the source. Players never receive the reference design or the `verify` notes |
| Q33 | Build-mode interaction after the slice | **Decided 2026-12-04:** parts library (lamps, turrets, cables, breakers, junction boxes, WAGO-type connectors) with an inventory per level; modals for every extra step, input, validation and question (§7.4a). Which further materials (switches, sockets, conduit…) join, and what they do in the game: **proposed 2026-12-04** in §7.4b (lighting control, conduit as cable protection, outdoor socket, structures); confirmed together with Q36 |
| Q34 | What makes lighting matter in the game? | **Decided 2026-12-04:** turrets fire only at zombies in lit areas, and most turrets have no lamp of their own. Lighting control parts (switch in L, two-way switching, motion sensor, twilight switch, emergency lighting) and separate lighting circuits follow real practice (§7.4b) |
| Q35 | Which screen size does the game design target first? | **Decided 2026-12-04:** desktop first for the design work. The app-wide touch-only rule still applies: every learning interaction must also work on a phone with touch only (`CLAUDE.md`). **Also decided 2026-12-04:** the game screens (level list, briefing, build, modals, results) use a dark scheme in the board palette; the app shell and the rest of the app stay light |
| Q36 | Turret and zombie roster, and the order parts unlock by level | **Open:** proposal in §7.4b, implemented as such in `parts.ts` (PD3c) so the library can show locked parts; to confirm before PD6 level content |
| Q37 | Who checks the real-world statements in part descriptions, event-log texts and design-error messages? | **Open:** default proposal: the same `verify` process as job-spec values (Q32); a teacher checks each statement before students see it. Applied in PD3c: `t1-first-light` lists the part-card and design-error statements in its `verify` array, so the level stays unreviewed until a teacher checks them |
| Q38 | Map size, store position and required zones | **Decided 2026-12-05:** the store stands in the centre of a bigger, 12 × 12 yard (zombies come from every side); `t1-first-light` was laid out again for it. **Zones are removed** (level format, readiness, map): the player decides where lamps and turrets go, as in a base-defence game; power-on only needs the order placed and connected (the order itself was removed by Q44). The PD3b/PD3c notes below that mention zones describe the state before this decision |
| Q39 | Connectors and junction-box wiring | **Decided 2026-12-05:** no 3-/5-port connector parts and no connectors in the library: connectors are free, unlimited and of any size. Tapping a junction box opens its wiring, where the player joins the cables' L, N and PE wires by hand (pick wires, then a connector or a new one). Wrong joins are allowed and not flagged while building; the consequence shows at power-on (short circuit and trips, faults through PE, N–PE joined, swapped L/N, missing or live PE, dark loads). The statements behind those messages are in the level's `verify` list (Q37) |
| Q40 | Night rules (PD4) | **Decided 2026-12-05:** the order is power-on → night → results (the prediction that came first was removed by Q41). The night is timed; it is survived when the store still stands at dawn, and the crates left count (zombies carry crates off and damage the store). Zombies: walkers and cable biters (a bite is a short circuit at that point of the cable). Night actions: reset a tripped breaker, switch a circuit off, switch a load off, pause (plus a speed-up). The server replays the tap log (§7.3). The overload delay and the bite are game simplifications listed in the level's `verify` (Q37) |
| Q41 | Calculation question before power-on | **Decided 2026-12-07:** removed. Power-on goes straight to the night: no prediction, no verdict or worked calculation on the results, and the readout hides no value. Game runs therefore create no practice attempts. Attempts stored earlier stay |
| Q42 | Stock limits and turret models | **Decided 2026-12-07:** the library has no stock limits; only the level's budget limits what a player places. A second heat tower of **1000 W** joins the 690 W one. Game-only numbers (to tune): lamp 5, heat tower 690 W 15, 1000 W 25 credits, budget 120; turret damage 6 and 9 per second, same range; 12 breaker slots |
| Q43 | Cable loading in tiers 1–2 now that loads are unlimited | **Open.** Extra loads can put more current on a thin cable than the 4 A/mm² guard allows, and the game shows no consequence (no verified current-carrying capacity before tier 3). Proposal: state the guard as this job's requirement (class B) and block power-on for a cable above it |
| Q44 | The client's order | **Decided 2026-12-07:** removed (level format, readiness, briefing). No particular loads are required; power-on only needs at least one load, with everything placed connected. The client's request stays as story text. The 4 A/mm² level check now counts the loads of the reference design. Earlier notes that mention the order describe the state before this decision |
| Q45 | What a tap on the map does while building | **Decided 2026-12-07:** three modes. **Investigate** (the default): a tap shows what is there (board, load, cable, crate, structure) with the readout's values; a junction box opens its wiring; empty ground does nothing. **Build:** the parts library appears and a tap places the picked part. **Destroy:** a tap removes a load or box with its cables, or a cable; the board asks which circuit, and a cell with several cables asks which one. The library's delete tile is gone |
| Q46 | Branching off a cable | **Decided 2026-12-07:** in build mode a tap on a cable puts a junction box into it, cutting the cable in two: with the box tool at once, with the cable tool as the start of the branch (the box is placed and paid when the branch is laid). Several cables on the cell: the player picks one. The new box is empty, so the player wires it as any other (Q39): until then the far half is dead |
| Q47 | Several nights per level, and an economy in step with the enemies | **Decided 2026-12-10** (§7.4c; the user accepted every default: 5 nights, lost crates stay lost, retry from the night's morning, 50 % refund): a level is a campaign of N nights (5 in tier 1) on the same yard. The installation persists. Income per night = night pay + saved crates × value + a bonus for a night without an overload trip; unspent money carries over; removing an earlier part refunds 50 %. Bitten cables must be replaced. Threat grows 20–30 % per night, and a balance check keeps income tied to what the next night needs. A lost night can be retried from its morning |
| Q48 | Walls and fences | **Decided 2026-12-11:** removed from the game: no `wall` or `fence` structure kind (a level file with one fails `content:check`), no library cards, no map drawing. The yard is the store and the crates, and zombies walk straight to them. The electric fence (tier 4, certified energiser) stays in the catalogue. Plan lines below that mention walls (the wall breaker, routing on walls) are future ideas and need a rethink before they are built |
| Q49 | A 1 m grid | **Decided 2026-12-11:** the map is made of 1 m cells (`cellLength_m: 1`). `t1-first-light` keeps its real yard, 36 × 36 m, so it is 36 × 36 cells; every cell quantity is ×3: coordinates, the store (12 × 6), speeds (1,8 and 2,4 cells/s), the lamp radius (9) and the turret range (15). A crate is still one cell (a crate is about a metre). Money is ×3 too, so a cable costs 1 or 2 credits per metre and everything else costs three times what it did (budget 360, lamp 15, heat tower 45 and 75, breaker 30 and 42, box 9, night pay 75, crate 15); balance and cable lengths are unchanged. The map zooms and pans (§7.2); the canvas bitmap is capped at a density of 2. Schema caps rose to a 64 × 64 grid, range and radius 40 cells, speed 30 cells/s |
| Q50 | The game in the main navigation | **Decided 2026-12-11:** the game is a root-level tab, "Játék", on the phone bar and the desktop header, in the place of "Szimulátor" (students: Kezdőlap · Tananyag · Számolás · Játék · Profil). The simulator stays on the home page and the topic hubs. Teachers and admins keep "Tanári" (five tabs) and reach the game from the home page. Guests see no game tab (it needs a login). The URLs stay `/:locale/game/power-defence/...`; the tab opens the level list and is active on every page below it. Plan §3.2 and Q24 are updated |
