# Power-defence design boards

A snapshot of the design canvas made on 2026-12-04
(<https://claude.ai/artifact/9mHbAa1g4FS6SVkaXBzyRa>, private to the owner's
account). The rules and decisions behind these boards are in
[`docs/POWER_DEFENCE.md`](../../POWER_DEFENCE.md) §7.4b. If a board and the doc
disagree, **the doc wins**.

## How to use these files

- Each `*.dc.html` file is one artboard: plain HTML with every colour, size and
  position written inline. Read it for exact values (colours, shapes, layout,
  Hungarian UI copy).
- They do **not** render on their own in a browser: they need the design
  canvas runtime (`./support.js`), which is not part of this repo.
- `canvas.json` is the canvas index: each board's position and size on the
  canvas.
- These are mock-ups, not code. Build the real screens with Mantine
  (menus, panels, modals) and PixiJS (the map), following `apps/web/CLAUDE.md`.
- **No number here is a standard or reference value.** Bracketed values
  (`[BUDGET]`, `[JOB SPEC]`, `[REF DATA]`, `[ÁR]`, `[HP]`, `[ρ]` …) are
  placeholders for level data or verified reference data. The only fixed
  electrical value used is the 230 V nominal voltage.

## Boards

| File | What it shows |
| --- | --- |
| `Main.dc.html` | Visual language: palette (one job per colour), conductor colours, shapes for attackers, defenders and infrastructure, rules of the look, PixiJS recipe |
| `Compound.dc.html` | The store yard: 12 assets (structures, stock, motor loads), a level-3 site plan, compound rules |
| `Lighting.dc.html` | Lighting as the turrets' vision, real lighting control parts, the switch-in-L rule |
| `Wiring.dc.html` | The energy path from source to load, a junction-box close-up, real rule → game effect table |
| `Roster.dc.html` | Turret types as real loads, 8 zombie types with target and counter |
| `Library.dc.html` | The parts library panel (tile states), the "new part" card, the unlock order by level |
| `Briefing.dc.html` | Desktop: level briefing (job spec, order, forecast, new parts, today's question) |
| `Build.dc.html` | Desktop: day build with the library, the yard map and the inspector |
| `Defend.dc.html` | Desktop: night defence, level 1 (grid failure, generator, K2 short circuit) |
| `NightYard.dc.html` | Desktop: night on the level-3 yard (crates, smashed lamp, crate thief) |
| `Results.dc.html` | Desktop: end-of-night results with the server verdict and worked calculation |
| `Dawn.dc.html` | Desktop: dawn verification (safe isolation, measurements, measurement report) |
| `Board.dc.html` | Desktop: distribution board close-up (main switch, RCD, MCBs, N and PE bars) |
| `Day.dc.html` | Phone: day build |
| `Night.dc.html` | Phone: night defence |

## Key tokens

| Role | Colour |
| --- | --- |
| Night ground | `#0B0F17` |
| Grid, dead cable | `#1B2333` |
| Live current | `#38E1F0` |
| Lamp light | `#FFE9B0` |
| Warning, voltage drop, trip | `#FFB23E` |
| Threat (zombies only) | `#FF4545` |
| Selection, ghost | `#A99BFF` |
| Structure | `#7C879A` |
| Stock (crates) | `#C9A46A` |
| Conductors | L `#8B5A2B` · N `#2F6FD6` · PE `#3FAF4A` / `#F2D13A` stripes |

Fonts: Space Grotesk (UI), JetBrains Mono (numbers, labels).
