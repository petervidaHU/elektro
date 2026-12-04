# Power-defence: game design

Status: **design + implementation plan** (design 2026-11-16, plan 2026-12-03).
See the plan's Decisions (Q27); the buildable plan is §7.

> **Standalone, not part of the roadmap** (decided 2026-12-03). This document is
> self-contained: the game's milestones (PD-M1, PD-M2), tasks and open questions
> (Q30–Q32) are tracked here only, not in `ROADMAP.md` or the plan's §4/§5. The
> game does not block and does not wait for the roadmap milestones; only PD8
> (dawn) needs the measurement simulator. All app-wide rules (`CLAUDE.md`:
> electrical correctness, reference-data process, i18n, touch-only, roles) still
> apply. Task IDs in this document use the prefix `PD`.

A practice mode inside the elektro app where the student defends a plot (a
warehouse against zombies) by planning and running its electrical installation.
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
| **Day: build** | Untimed (pause) | Places the source, distribution board, cables (type, cross-section, length on the grid), MCBs, RCDs and loads (lamps, sensors, turrets) within a budget. Before "power on", answers **one prediction** (e.g. branch current, ΔU% to a turret); a correct prediction earns a bonus | Load demand, design current, voltage drop, cable selection, Ib ≤ In ≤ Iz |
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
| Turret | ✓ | Power draw with an inrush spike when firing; fire rate scales with voltage |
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
  client-only. Menus, the prediction prompt and the results screen stay Mantine.
- **Touch:** snap grid; tap a component, tap a target to connect; large hit areas;
  night actions are single taps on highlighted devices. No drag precision needed.
- **i18n:** all texts via i18next keys, as everywhere else.
- **Persistence:** level results stored like practice attempts (topic, score,
  predictions right/wrong); the game state itself is client-side for the MVP.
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
  "2–4 A/mm²" guard the voltage-drop templates use).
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
  prediction.ts   PD5  which value to predict for a design; checks it with practice/tolerance.ts
  sim.ts          PD4  deterministic night step(state, dt, events, rng): pure, seeded, testable
apps/api/content/games/power-defence/levels/*.json   PD6  level files (texts are i18n keys)
apps/api   routes/game.ts   PD5  GET levels (+ lock state), POST run (design, prediction, outcome)
apps/web   routes/game-power-defence.tsx, game-level.tsx  PD3/PD4  Mantine shell + client-only PixiJS canvas
apps/web   routes/game-run.tsx   PD5  results screen (verdict, worked calculation, power-on outcome)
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
- **Grid and touch:** portrait 8 × 12 grid with ≥ 44 px cells; tap a component
  in the Mantine tray, tap a cell to place; tap a cell, tap another to run a
  cable; cable size and device rating are chosen in a Mantine bottom sheet, not
  on the canvas. No drag, pinch or long-press is required.

### 7.3 Progress and trust

- **The server checks every prediction.** The client posts the level id, seed,
  the full design and the predicted value. The API rebuilds the circuit with the
  shared solver and decides right or wrong with the practice tolerance rules;
  the client's verdict is never stored (same rule as §2.5 of the plan).
- **Predictions are stored as practice attempts** (`practice_attempts` with
  `session_id = NULL`, `task_ref = "power-defence.<levelId>.prediction"`,
  difficulty = tier, capped at 3). A correct prediction is `unaided`; a wrong
  one is `solution_shown`, because the results screen then shows the worked
  calculation. This feeds `computeMastery` unchanged and matches Q30's default.
- **Night results are not trusted for mastery.** They go to a new `game_runs`
  table (user, level, seed, design JSON, nights survived, penalties, timestamps)
  for History (🎮 entries) and teacher insights only.
- **Access:** login required (like practice). Teachers see students' game runs
  in the existing student detail page.

### 7.4 Tasks and order

Each task is one PR. Sizes: S ≈ 1 day, M ≈ 2–3 days, L ≈ 1 week.

| ID | Task | Depends on | Size | Done when |
| --- | --- | --- | --- | --- |
| PD1 | Radial circuit solver (`circuit.ts`): source → main breaker → circuits → cables → loads; per-branch I, ΔU, ΔU%, delivered P, overload/short-circuit trip decisions from explicit device data. Test-first, first tests from textbook voltage-drop examples plus the calculator-parity test | – | M | Unit tests green; parity test against `calculateVoltageDrop` |
| PD2 | Level format + validator (`level.ts`) and the `mcb-trip-characteristics` key in `REQUIRED_TABLES`; `content:check` also validates level files | PD1 | S | A broken or unsafe level file fails `content:check` |
| PD3 | Game route, client-only Pixi canvas, grid, build mode with tap-to-place and tap-to-connect, bottom sheet for sizes and ratings, live ΔU readout per load | PD1, PD2 | L | One level can be built with touch only on a phone viewport |
| PD5 | Prediction prompt, `POST /api/game/runs` with server-side check, `game_runs` table + migration, results screen with the worked calculation, History entry | PD1, PD3 | M | Fastify `inject` tests per role; a correct prediction raises topic progress |
| PD4 | Night loop (`sim.ts`): seeded waves, load spikes, cable damage, trips, tap actions (reset, isolate, switch zone); lamp radius and turret rate from delivered power | PD1, PD3 | L | Deterministic sim tests; one night playable end to end |
| PD6 | Content: one map, 5 nights across tiers 1–2 (playable without tables) + tier-3 levels written but locked until tables are verified | PD2, PD4 | M | Levels pass the validator; teacher has checked them (Q32) |
| PD7 | Later: RCD, insulation faults, hazard events (tier 4); needs a verified RCD table | PD4 | M | – |
| PD8 | Later: dawn verification with the simulator's instruments (tier 5) | M5 simulator | M | – |
| PD9 | Later: three-phase supply, sub-boards, selectivity (tier 6) | PD4 | L | – |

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

**Checkpoint after the slice:** let one or two students play the slice on a
phone and watch whether they calculate or guess. Only then build PD4.

**Estimate:** MVP (PD1–PD6) ≈ 4–5 weeks of focused work; the vertical slice
(PD1, PD2, PD3, PD5) ≈ 2–2½ weeks.

### 7.4a Build mode v2: parts library and modals (PD3b)

Decided with the user on 2026-12-04 (Q33), after playing the slice:

- **Inventory, not fixed sites.** A level lists the client's order (e.g. 3 ×
  115 W lamp, 1 × 690 W turret) and marks **zones** on the map that must be lit
  (`light`, needs a lamp inside) or defended (`defend`, needs a turret
  inside). The player places every inventory item anywhere on free cells, so
  placement changes the cable lengths and therefore the numbers. Power-on needs
  every item placed and connected and every zone covered.
- **Parts library.** A tray above the map with every part the level offers:
  loads (with how many are left), cables (per cross-section), breakers (placed
  into the board, which has a fixed number of slots: one slot per circuit),
  junction boxes and connectors (WAGO-type, 3- or 5-port; port counts and
  prices are level data), and a delete tool. Pick a part, then tap the map.
- **Realistic wiring rule.** A cable starts at the board (on a circuit) or at a
  junction box, and ends at a junction box or a load. Branches are made only
  in junction boxes. A box needs connectors for L, N and PE (3 pieces of the
  chosen type), and each connector needs at least as many ports as there are
  cables in the box. Connectors are modelled as ideal (no resistance, no rated
  current) until a verified source for their data exists.
- **Modals** (full-screen on phones) for every extra step, user input,
  validation and question: the settings after laying a cable (circuit,
  cross-section), the connector choice when placing a box, the prediction
  question, and a notice when a tap is not allowed. Live design problems stay
  in the readout.
- **Prediction target** for a load quantity names a load *option* that the
  inventory holds exactly once (e.g. "the turret"), because the player decides
  where it stands.
- **Later (Q33 follow-up):** further electrician materials (switches, sockets,
  conduit, cable clips) once their game role is decided.

### 7.5 Acceptance tests

- **PD-M1, slice (PD1, PD2, PD3, PD5):** a student opens the game on a phone viewport, builds a
  circuit with a lamp and a turret by touch only, answers the prediction, sees
  the server's verdict with the worked calculation, and the topic shows progress.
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
- *Trial and error instead of calculation:* the prediction step before
  "power on" plus bonuses for correct predictions; the results screen shows the
  calculation behind each failure.
- *Teaching unsafe habits:* unsafe designs are always penalised (§3); values
  only from verified reference data.
- *Fiddly wiring on phones:* snap grid, tap-to-connect, no free drawing.
- *Scope creep / balancing effort:* MVP limited to tiers 1–3 and one map; new
  content is mainly level JSON, not code.

## 9. Decisions and open questions

| # | Question | Status |
| - | --- | --- |
| Q28 | Theme: warehouse vs. zombies, or something milder? | **Decided 2026-11-16:** zombies for now; may change later |
| Q29 | Rendering library | **Decided 2026-11-16:** **PixiJS** (renderer only); the game loop and state are our own code |
| Q30 | Does game play count towards mastery, or only towards "started/practising"? | **Open.** Default, implemented in PD5: every prediction is a practice attempt (§7.3); a correct one is `unaided`, a wrong one `solution_shown`, so only correct predictions count towards "mastered"; night results never count |
| Q31 | Is the game scheduled on the roadmap (after the simulator)? | **Decided 2026-12-03:** no, it is a standalone track with its own milestones (PD-M1, PD-M2); only PD8 waits for the simulator |
| Q32 | Who checks a level's job-spec values (class B, §7.1) before students see it? | **Decided 2026-12-04:** Claude pre-fills the job-spec values (e.g. breaker trip currents from the B characteristic of MSZ EN 60898-1) and lists each one in the level file's `verify` array. A level with open `verify` items is **unreviewed**: teachers and admins always see it, students only when the admin allows unapproved drafts. A teacher removes each item after checking it against the source. Players never receive the reference design or the `verify` notes |
| Q33 | Build-mode interaction after the slice | **Decided 2026-12-04:** parts library (lamps, turrets, cables, breakers, junction boxes, WAGO-type connectors) with an inventory per level; modals for every extra step, input, validation and question (§7.4a). Which further materials (switches, sockets, conduit…) join, and what they do in the game: **open** |
