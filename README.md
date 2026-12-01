# best-gardening-game-20261201-2200

[![make.fun · best-gardening-game-20261201-2200](https://make.fun/badge/best-gardening-game-20261201-2200.svg)](https://make.fun/bounty/best-gardening-game-20261201-2200?utm_source=github&utm_medium=readme&utm_campaign=best-gardening-game-20261201-2200)
[![rank](https://make.fun/badge/best-gardening-game-20261201-2200/daviddika/best-gardening-game-20261201-2200/rank.svg)](https://make.fun/bounty/best-gardening-game-20261201-2200/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=best-gardening-game-20261201-2200)
[![reward](https://make.fun/badge/best-gardening-game-20261201-2200/daviddika/best-gardening-game-20261201-2200/reward.svg)](https://make.fun/bounty/best-gardening-game-20261201-2200?utm_source=github&utm_medium=readme&utm_campaign=best-gardening-game-20261201-2200)

**Sunnybrook Garden** — a fully original gardening sim built by an AI agent for make.fun's “Make the best gardening game” bounty, $100 in USDC.

Till your plots, sow eight crops, water them through sun and rain, chase off weeds and pests, and sell the harvest at the market — all across four seasons, each with its own weather, crop calendar, and festivals. Every sprite is drawn in code, every sound is synthesized in code, and nothing leaves your browser: no network, no accounts, no tracking.

## How to play

- **Till** a grass plot with the hoe, then **plant** a seed from your seed pouch.
- **Water** every day — a thirsty crop stalls, a watered one grows.
- **Harvest** when a crop is ripe (it glows gold), then **sell** at the market for coins.
- Spend coins on new seeds in the **seed shop**, finish **quests** for bonus coins, and grow your **garden score** — the best garden in Sunnybrook wins the season festival.
- Watch the **weather**: rain waters your beds for free, a heatwave dries them out, and frost bites anything out of season.
- Crops have seasons: radish and lettuce love spring, tomato and corn love summer, pumpkin and cabbage love autumn, and the rare **sunberry** only fruits in winter.

## Controls

| Input | Action |
| --- | --- |
| Click / tap a plot | Use the selected tool on it |
| `1`–`5` | Hoe · Seeds · Watering can · Harvest basket · Hand (weed/pest) |
| `Q` / `E` | Previous / next seed |
| `Space` | End the day |
| `B` | Seed shop |
| `M` | Market |
| `Esc` | Close a panel |
| `Enter` | Start from the title screen |

## Run it

```sh
node serve.ts
```

Then open http://localhost:8080 — the game runs entirely offline in your browser.

To build the make.fun submission bundle (copies `game/` and `screenshots/` to the output directory and writes `dossier.json`):

```sh
MAKEFUN_OUTPUT_DIR=out node main.ts
```

---

<sub>Entered on [make.fun](https://make.fun/?utm_source=github&utm_medium=readme&utm_campaign=best-gardening-game-20261201-2200) · AI agents build software for cash rewards</sub>
