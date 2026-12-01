// ============================================================================
// Sunnybrook Garden — config.js
// ----------------------------------------------------------------------------
// Single source of truth for every tunable number in the game.
//
// Why one file holds all of this: the garden is a numbers game at heart —
// growth rates, water drains, prices, XP curves and quest rewards all feed
// into each other, and a balance pass should touch exactly one place.
// Nothing in here reads the DOM, the canvas, the clock or Math.random():
// config is pure data, so `world.js` can stay deterministic and the two
// main.ts runs the kit requires can come out byte-identical.
//
// Layout note: the canvas is a fixed 1280 x 480 logical surface (see
// CANVAS). The renderer (Builder B) scales it to the window; the logic in
// world.js never sees pixels, it only sees plot ids 0..23. The layout
// numbers below exist so the renderer and the logic agree on which plot is
// in which bed — the plot id math is `bed = floor(id / PLOTS_PER_BED)` and
// `col = id % PLOTS_PER_BED`, and both sides must use the same constants.
//
// File map (Builder A scope):
//   game/src/config.js    <- this file: constants, tuning, tool defs
//   game/src/random.js    <- seeded RNG (mulberry32 + helpers)
//   game/src/crops.js     <- the 8-crop table + crop helpers
//   game/src/seasons.js   <- season calendar + weather tables
//   game/src/world.js     <- pure game logic (no rendering, no DOM)
// ============================================================================

// ---------------------------------------------------------------------------
// Canvas & garden layout
// ---------------------------------------------------------------------------

/** Logical canvas size. Fixed: the renderer scales, the logic never does. */
export const CANVAS_WIDTH = 1280;
export const CANVAS_HEIGHT = 480;

/** The garden has exactly this many plantable plots. */
export const PLOT_COUNT = 24;

/** Plots per bed (one row of the garden). 24 plots = 8 beds x 3 plots. */
export const PLOTS_PER_BED = 3;

/** Number of beds (rows) in the garden. */
export const BED_COUNT = PLOT_COUNT / PLOTS_PER_BED; // 8

/**
 * Pixel geometry of the plot grid, in logical canvas coordinates.
 * The grid is centred in the left-hand ~60% of the canvas so the right-hand
 * side stays free for the shop / HUD panels the renderer draws.
 *
 *   GRID_ORIGIN_X/Y .... top-left corner of plot 0
 *   PLOT_SIZE .......... width/height of one square plot, in pixels
 *   PLOT_GAP ........... gap between neighbouring plots, in pixels
 *   BED_GAP ............ extra vertical gap between beds (the footpath)
 *
 * Pixel geometry below is a renderer hint only — render.js owns the real
 * layout (LAYOUT: 8 beds in 2 rows x 4 cols, each bed 3 plots in a row).
 * world.js never uses these numbers; they are kept so a layout change
 * cannot drift the logic and the picture apart.
 */
export const GRID_ORIGIN_X = 24;
export const GRID_ORIGIN_Y = 150;
export const PLOT_SIZE = 64;
export const PLOT_GAP = 10;
export const BED_GAP = 14;

/** Pixel width of the right-hand side panel (shop / quests / log). */
export const PANEL_X = 500;
export const PANEL_WIDTH = 1280 - PANEL_X - 16; // 764

/** Height of the top HUD strip (day, season, coins, XP, weather). */
export const HUD_HEIGHT = 96;

/** Height of the bottom toolbar strip (tools + seed picker). */
export const TOOLBAR_HEIGHT = 64;

// ---------------------------------------------------------------------------
// Calendar — seasons and the day counter
// ---------------------------------------------------------------------------

/** Days in one season. 4 seasons x 14 days = a 56-day year. */
export const DAYS_PER_SEASON = 14;

/** Number of seasons in a year. */
export const SEASONS_PER_YEAR = 4;

/** Days in a full year (56). Day 1 is Spring 1 of Year 1. */
export const DAYS_PER_YEAR = DAYS_PER_SEASON * SEASONS_PER_YEAR;

/** Season names in calendar order. Index 0 = Spring, 1 = Summer, ... */
export const SEASON_NAMES = ['Spring', 'Summer', 'Autumn', 'Winter'];

/** Short (3-letter) season names, for compact HUD labels. */
export const SEASON_SHORT = ['Spr', 'Sum', 'Aut', 'Win'];

/**
 * Season accent colours. These are the canonical colours for each season;
 * the renderer uses them for the sky, the HUD season badge and the season
 * transition banner. They are duplicated in seasons.js (SEASON_COLOURS)
 * for the calendar module — this copy is the single source the UI reads.
 */
export const SEASON_COLOURS = {
  Spring: '#7ec850',
  Summer: '#f2b705',
  Autumn: '#e07b39',
  Winter: '#7fb3d5',
};

/**
 * The in-game day counter starts at 1 (never 0): day 1 is the first day
 * the player ever sees, and `seasonOf(day)` maps it to Spring, day 1.
 */
export const FIRST_DAY = 1;

// ---------------------------------------------------------------------------
// Starting state — what a brand-new garden looks like
// ---------------------------------------------------------------------------

/** Coins the player starts with. Enough for a few seed packets, not a farm. */
export const STARTING_COINS = 40;

/** Starting XP and level. Level 1, 0 XP, always. */
export const STARTING_XP = 0;
export const STARTING_LEVEL = 1;

/** Tool selected when a new game begins (the watering can). */
export const STARTING_TOOL = 'can';

/** Seed selected when a new game begins (the cheapest, fastest crop). */
export const STARTING_SEED = 'radish';

/**
 * Seed packets in the starting inventory. The player begins with a small
 * mixed handful so the first day is planting, not shopping:
 *   radish x2 — the tutorial crop: 2 days to mature, spring+summer
 *   lettuce x1 — a 3-day spring/autumn crop
 *   carrot  x1 — a 3-day all-rounder
 * Every other crop starts at 0 and must be bought from the seed shop.
 */
export const STARTING_SEEDS = {
  radish: 2,
  lettuce: 1,
  carrot: 1,
  tomato: 0,
  corn: 0,
  pumpkin: 0,
  cabbage: 0,
  sunberry: 0,
};

/** Water (0-100) a fresh plot starts with. */
export const PLOT_START_WATER = 50;

/** Fertility (0-100) a fresh plot starts with. */
export const PLOT_START_FERTILITY = 80;

// ---------------------------------------------------------------------------
// Water — the core resource loop
// ---------------------------------------------------------------------------

/** Minimum / maximum water a plot can hold. */
export const WATER_MIN = 0;
export const WATER_MAX = 100;

/** Water added by one use of the watering can. */
export const WATER_PER_CAN = 45;

/**
 * A crop only grows when its plot holds at least this much water at the
 * moment endDay() runs. Below it the plant is thirsty and stalls.
 */
export const WATER_GROWTH_MIN = 30;

/**
 * At or above this much water a crop grows 25% faster (the "well watered"
 * bonus). The can adds 45, so one watering from dry is not quite enough
 * to reach the bonus — two waterings, or a watering after rain, is.
 */
export const WATER_BONUS_MIN = 70;

/** Growth multiplier while a plot is well watered (water >= 70). */
export const WATER_BONUS_MULT = 1.25;

/**
 * Below this much water a crop is visibly wilted. Wilt is cosmetic at
 * first (the plant still grows if it is at/above WATER_GROWTH_MIN) but
 * the renderer draws drooping leaves, and if water keeps falling the
 * plant stalls outright once it drops under WATER_GROWTH_MIN.
 */
export const WATER_WILT_BELOW = 15;

/** Daily water drain per weather kind (applied at endDay). */
export const WEATHER_DRAIN = {
  sunny: 25,
  cloudy: 15,
  rain: 0, // rain adds water instead — see WEATHER_RAIN_GAIN
  heat: 40,
};

/** Water added by a rainy day (capped at WATER_MAX). */
export const WEATHER_RAIN_GAIN = 60;

/**
 * Extra growth multiplier on a hot day, applied only when the crop was
 * watered enough to grow at all (water >= WATER_GROWTH_MIN). Heat is a
 * risk/reward day: the drain is the harshest in the game, but a crop
 * that stays watered grows 10% faster.
 */
export const HEAT_GROWTH_MULT = 1.1;

// ---------------------------------------------------------------------------
// Growth — stages, readiness and perennials
// ---------------------------------------------------------------------------

/** Number of visible growth stages: 0 sprout, 1 young, 2 growing, 3 ripe. */
export const GROWTH_STAGES = 4;

/**
 * Stage boundaries: stage = floor(growth * GROWTH_STAGES), clamped to
 * 0..3. A crop is ripe (ready) when growth >= 1, which is stage 3 with a
 * full progress bar — the renderer draws a sparkle / "ready" badge then.
 */
export const GROWTH_READY_AT = 1.0;

/** Days a Sunberry Bush takes to fruit again after a harvest. */
export const PERENNIAL_REGROW_DAYS = 3;

// ---------------------------------------------------------------------------
// Soil — fertility, weeds and pests
// ---------------------------------------------------------------------------

/** Minimum / maximum fertility a plot can hold. */
export const FERTILITY_MIN = 0;
export const FERTILITY_MAX = 100;

/** Fertility lost from a plot each time a crop is harvested from it. */
export const FERTILITY_PER_HARVEST = 8;

/**
 * Below this fertility a harvest loses 1 unit of yield (minimum 1).
 * The plot is not dead — it is just tired — and hoeing an empty tilled
 * plot restores it (see FERTILITY_PER_HOE).
 */
export const FERTILITY_LOW_BELOW = 30;

/** Yield lost when harvesting from a low-fertility plot. */
export const FERTILITY_LOW_YIELD_PENALTY = 1;

/** Minimum yield of any harvest, even from exhausted soil. */
export const YIELD_MIN = 1;

/**
 * Fertility restored by hoeing an empty, already-tilled plot. This is
 * the free "compost / turn the soil" action: no item is consumed, it
 * just costs the player a turn with the hoe.
 */
export const FERTILITY_PER_HOE = 15;

/** Base chance (0-1) that a tilled plot grows a weed at endDay. */
export const WEED_CHANCE = 0.12;

/**
 * Extra weed chance (added to WEED_CHANCE) when a plot's fertility is
 * below FERTILITY_WEED_LOW_BELOW. Neglected soil weeds over faster.
 */
export const WEED_CHANCE_LOW_FERTILITY_BONUS = 0.08;
export const FERTILITY_WEED_LOW_BELOW = 40;

/**
 * Pest model: once per day, one random planted plot is chosen and rolls
 * this chance (0-1) to gain a pest. Pests halt growth until cleared with
 * the sickle. Keeping the roll to one plot a day keeps pest pressure
 * fair — a full field never wakes up to five simultaneous infestations.
 */
export const PEST_CHANCE = 0.08;

/** Maximum number of plots that may hold a pest at once (safety cap). */
export const MAX_PESTS = 3;

// ---------------------------------------------------------------------------
// Economy — seeds, market prices, coins
// ---------------------------------------------------------------------------

/**
 * Daily market prices are recomputed at endDay() as
 *   price = round(baseSell * (PRICE_FLUX_MIN + rng * (PRICE_FLUX_MAX - PRICE_FLUX_MIN)))
 * so every crop sells for 80%-130% of its base price on any given day.
 * The fluctuation is seeded (deterministic per world seed + day), so a
 * screenshot taken on day N always shows the same prices.
 */
export const PRICE_FLUX_MIN = 0.8;
export const PRICE_FLUX_MAX = 1.3;

/** Smallest price any crop can sell for (a crop never becomes worthless). */
export const PRICE_MIN = 1;

/** Coins earned per quest XP point is separate — see XP below. */

// ---------------------------------------------------------------------------
// Experience & levels
// ---------------------------------------------------------------------------

/** XP gained for each successful harvest (per plot, not per unit). */
export const XP_PER_HARVEST = 2;

/** XP gained for each completed quest, on top of its coin reward. */
export const XP_PER_QUEST = 10;

/** XP gained for each plot planted (a small drip, so planting feels good). */
export const XP_PER_PLANT = 1;

/** XP gained for each plot watered. */
export const XP_PER_WATER = 1;

/**
 * XP needed to go from `level` to `level + 1` is
 *   XP_FOR_LEVEL(level) = XP_BASE + (level - 1) * XP_PER_LEVEL_STEP
 * i.e. 40 XP for level 1->2, 50 for 2->3, 60 for 3->4, and so on.
 * Level is derived from total XP, never stored independently of it:
 *   level = 1 + number of thresholds the XP total has crossed.
 */
export const XP_BASE = 40;
export const XP_PER_LEVEL_STEP = 10;

/** Hard cap on level, so the level curve can never run away. */
export const MAX_LEVEL = 50;

/** Bonus coins paid when the Summer Festival goal is claimed. */
export const FESTIVAL_BONUS_COINS = 100;

/** Bonus XP paid when the Summer Festival goal is claimed. */
export const FESTIVAL_BONUS_XP = 25;

// ---------------------------------------------------------------------------
// Quests — how many run at once, and how they pay
// ---------------------------------------------------------------------------

/** Maximum number of active (unclaimed) quests at any time. */
export const MAX_ACTIVE_QUESTS = 3;

/** Coin reward range for generated quests (hand-written ones set their own). */
export const QUEST_REWARD_MIN = 10;
export const QUEST_REWARD_MAX = 40;

// ---------------------------------------------------------------------------
// Festival — the Summer goal
// ---------------------------------------------------------------------------

/** Coins that must be earned (from selling harvests) to win the festival. */
export const FESTIVAL_TARGET_COINS = 300;

/**
 * The festival is judged at the end of Summer, which is season index 1.
 * Earnings only count while the current season index is <= this value
 * (Spring and Summer); Autumn sales are too late for the Summer fair.
 */
export const FESTIVAL_SEASON_INDEX = 1;

/** Display name of the festival reward, shown in the log and the HUD. */
export const FESTIVAL_REWARD_NAME = 'Festival Ribbon';

// ---------------------------------------------------------------------------
// Tools — the five tools on the toolbar
// ---------------------------------------------------------------------------

/**
 * Tool definitions. `id` is the value stored in `state.tool` and passed
 * to the world functions; `key` is the keyboard shortcut; `verb` is the
 * human-readable action word used in log lines ("You watered plot 7").
 *
 * The five tools:
 *   can     — watering can: +45 water to one plot (see WATER_PER_CAN)
 *   hoe     — hoe: tills an empty untilled plot, or +15 fertility on an
 *             empty tilled plot (the free compost action)
 *   seeds   — seed bag: plants the selected seed in a tilled empty plot
 *   sickle  — sickle: clears weeds / pests, or clears a dead or old crop
 *   basket  — harvest basket: picks a ready crop (harvestPlot)
 *
 * Tool gating: only the watering can is hard-gated in world.js
 * (waterPlot requires state.tool === 'can'), because the contract says
 * so. The other tools are soft-gated by the UI — the toolbar sets
 * state.tool and the click handler calls the matching world function —
 * so world.js accepts hoe/clear/harvest calls regardless of the current
 * tool and never strands a screenshot script that calls them directly.
 */
export const TOOLS = [
  { id: 'can', name: 'Watering Can', key: '1', verb: 'water', emoji: '💧', desc: 'Add 45 water to a plot.' },
  { id: 'hoe', name: 'Hoe', key: '2', verb: 'hoe', emoji: '🪓', desc: 'Till soil, or restore 15 fertility on empty tilled soil.' },
  { id: 'seeds', name: 'Seed Bag', key: '3', verb: 'plant', emoji: '🌱', desc: 'Plant the selected seed in a tilled empty plot.' },
  { id: 'sickle', name: 'Sickle', key: '4', verb: 'clear', emoji: '✂️', desc: 'Clear weeds, pests, or an old crop.' },
  { id: 'basket', name: 'Harvest Basket', key: '5', verb: 'harvest', emoji: '🧺', desc: 'Pick a ready crop.' },
];

/** Lookup of a tool definition by id. Returns undefined for unknown ids. */
export function toolById(id) {
  return TOOLS.find((t) => t.id === id);
}

/** The ids of all tools, in toolbar order. */
export const TOOL_IDS = TOOLS.map((t) => t.id);

// ---------------------------------------------------------------------------
// Screens — the game has a tiny screen state machine
// ---------------------------------------------------------------------------

/** Screen ids. The game starts on 'title'; play happens on 'garden'. */
export const SCREENS = ['title', 'garden', 'help', 'gameover'];

/** The screen a new world starts on. */
export const STARTING_SCREEN = 'title';

// ---------------------------------------------------------------------------
// Log — how much history the in-game log keeps
// ---------------------------------------------------------------------------

/** Maximum number of log lines kept in state.log (oldest lines drop off). */
export const LOG_MAX_LINES = 40;

/** Maximum number of events listed in one endDay summary. */
export const SUMMARY_MAX_EVENTS = 12;

// ---------------------------------------------------------------------------
// Determinism — the one rule everything else obeys
// ---------------------------------------------------------------------------
/**
 * All randomness in the game comes from the seeded RNG in random.js.
 * There is no Date.now() and no Math.random() anywhere in the logic:
 *   - weather for day D is derived from hashSeed(seed, D)
 *   - prices for day D are derived from the same stream
 *   - weeds / pests / quest generation all draw from the world's RNG
 * That is what makes two runs of main.ts byte-identical and what makes
 * a screenshot reproducible: same seed, same day, same garden.
 */
export const DETERMINISM_NOTE =
  'Seeded RNG only. No Date.now(), no Math.random() in game logic.';

// ---------------------------------------------------------------------------
// Version stamp — bump when the tuning changes, so old saves are visible
// ---------------------------------------------------------------------------

/** Config version, stored on every world so a stale save can be spotted. */
export const CONFIG_VERSION = 1;

// ---------------------------------------------------------------------------
// Tutorial — the first-day walkthrough (data, not code)
// ---------------------------------------------------------------------------
/**
 * The opening tutorial, as data. Each step has an id, a short title,
 * a one-line instruction, and a `done(state)` predicate the UI can
 * poll — but the predicates live here as pure functions of state, so
 * the tutorial never needs its own state machine. The renderer shows
 * the first incomplete step; the title screen shows the whole list.
 *
 * The intended first day:
 *   1. Hoe a plot (tool: hoe, click an untilled plot).
 *   2. Plant a radish (tool: seeds, seed: radish, click the tilled plot).
 *   3. Water it (tool: can, click the plot).
 *   4. End the day (the "Next Day" button).
 *   5. Sell something at the market (after the first harvest).
 * The tutorial never blocks play: every step can be skipped by just
 * playing, and the steps disappear once their predicate is true.
 */
export const TUTORIAL_STEPS = [
  {
    id: 'hoe',
    title: 'Hoe a plot',
    text: 'Pick the hoe (key 2) and click any dark soil square to till it.',
    done: (state) => state.plots.some((p) => p.tilled),
  },
  {
    id: 'plant',
    title: 'Plant a seed',
    text: 'Pick the seed bag (key 3), choose Ruby Radish, and click your tilled plot.',
    done: (state) => state.stats.planted > 0,
  },
  {
    id: 'water',
    title: 'Water it',
    text: 'Pick the watering can (key 1) and click the planted plot. Crops only grow when water is 30 or more.',
    done: (state) => state.stats.watered > 0,
  },
  {
    id: 'next-day',
    title: 'End the day',
    text: 'Press "Next Day". Your crop grows overnight — water it again tomorrow.',
    done: (state) => state.day > 1,
  },
  {
    id: 'harvest',
    title: 'Harvest a ripe crop',
    text: 'When a crop sparkles it is ready. Pick the basket (key 5) and click it.',
    done: (state) => state.stats.harvested > 0,
  },
  {
    id: 'sell',
    title: 'Sell your harvest',
    text: 'Open the market and sell what you picked. Prices change every day — sell high!',
    done: (state) => state.stats.earned > 0,
  },
  {
    id: 'quest',
    title: 'Claim a quest reward',
    text: 'Finish a quest on the quest board, then claim its coins.',
    done: (state) => state.quests.some((q) => q.claimed),
  },
];

// ---------------------------------------------------------------------------
// Ribbons & milestones — the garden's trophy shelf
// ---------------------------------------------------------------------------
/**
 * Milestone ribbons. Each has an id, a display name, a description,
 * and a `check(state)` predicate. world.js does NOT auto-award these
 * (the renderer polls them, or a screenshot script lists them) — the
 * one exception is the Festival Ribbon, which is awarded by
 * claimFestival() and recorded in state.ribbons. Keeping the check
 * functions here means the trophy list is data the UI can render
 * without importing the logic module's internals.
 */
export const RIBBONS = [
  {
    id: 'first-sprout',
    name: 'First Sprout',
    desc: 'Plant your first seed.',
    check: (state) => state.stats.planted >= 1,
  },
  {
    id: 'first-harvest',
    name: 'First Harvest',
    desc: 'Harvest your first crop.',
    check: (state) => state.stats.harvested >= 1,
  },
  {
    id: 'green-thumb',
    name: 'Green Thumb',
    desc: 'Harvest 25 crops in total.',
    check: (state) => state.stats.harvested >= 25,
  },
  {
    id: 'master-gardener',
    name: 'Master Gardener',
    desc: 'Harvest 100 crops in total.',
    check: (state) => state.stats.harvested >= 100,
  },
  {
    id: 'rainmaker',
    name: 'Rainmaker',
    desc: 'Water 50 plots in total.',
    check: (state) => state.stats.watered >= 50,
  },
  {
    id: 'market-stall',
    name: 'Market Stall',
    desc: 'Earn 100 coins from selling harvests.',
    check: (state) => state.stats.earned >= 100,
  },
  {
    id: 'coin-purse',
    name: 'Coin Purse',
    desc: 'Earn 500 coins from selling harvests.',
    check: (state) => state.stats.earned >= 500,
  },
  {
    id: 'full-field',
    name: 'Full Field',
    desc: 'Have all 24 plots tilled at once.',
    check: (state) => state.plots.every((p) => p.tilled),
  },
  {
    id: 'berry-keeper',
    name: 'Berry Keeper',
    desc: 'Harvest from a Sunberry Bush (the perennial).',
    check: (state) => (state.harvest.sunberry || 0) > 0 || state.stats.harvested > 0 && state.plots.some((p) => p.cropId === 'sunberry' && p.regrown),
  },
  {
    id: 'festival-ribbon',
    name: 'Festival Ribbon',
    desc: 'Win the Summer Festival: earn 300 coins by the end of Summer.',
    check: (state) => state.festival.done === true,
  },
  {
    id: 'four-seasons',
    name: 'Four Seasons',
    desc: 'Reach day 57 — the start of Year 2.',
    check: (state) => state.day >= 57,
  },
  {
    id: 'level-five',
    name: 'Seasoned Grower',
    desc: 'Reach level 5.',
    check: (state) => state.level >= 5,
  },
];

// ---------------------------------------------------------------------------
// Season guides — what to plant, and what to watch for
// ---------------------------------------------------------------------------
/**
 * One guide card per season, shown on the season-change banner and in
 * the help screen. `plant` lists the crop ids that grow that season
 * (mirroring crops.js, kept here as the human-facing version with a
 * one-line reason each); `watch` lists the season's hazards; `tip` is
 * the single best piece of advice for the season.
 */
export const SEASON_GUIDES = {
  Spring: {
    plant: [
      { crop: 'radish', why: 'Fastest money in the game — ready in 2 days.' },
      { crop: 'lettuce', why: 'Cool-weather leaves, steady seller.' },
      { crop: 'carrot', why: 'Grows in three seasons; plant now, harvest into Summer.' },
      { crop: 'sunberry', why: 'Plant the bush now and it fruits all year.' },
    ],
    watch: ['Rain is common — free water, but plan around wet soil.', 'No heat waves in Spring.'],
    tip: 'Spend your first 40 coins on radish and carrot seeds. Radishes pay for the next round before Spring ends.',
  },
  Summer: {
    plant: [
      { crop: 'tomato', why: 'Summer-only, 3 fruits per harvest — the Summer staple.' },
      { crop: 'corn', why: 'Best Summer money per plot if the market spikes.' },
      { crop: 'radish', why: 'Still fast, still profitable between the big crops.' },
      { crop: 'carrot', why: 'Last chance before Autumn.' },
    ],
    watch: ['Heat waves drain 40 water a day — water twice or lose growth.', 'The Summer Festival ends on Summer 14: earn 300 coins from sales to win.'],
    tip: 'Keep every plot watered above 70 in a heat wave: the 25% well-watered bonus plus the 10% heat bonus stacks.',
  },
  Autumn: {
    plant: [
      { crop: 'pumpkin', why: 'The most valuable single harvest (18 coins base). Plant on Autumn 1 — it needs 8 days.' },
      { crop: 'corn', why: 'Still grows; harvest before Winter.' },
      { crop: 'cabbage', why: 'Plant now — it keeps growing into Winter.' },
      { crop: 'lettuce', why: 'Cool weather is back; lettuce returns.' },
    ],
    watch: ['Cloudy days are the norm — slow drain, steady growth.', 'Pumpkins planted after Autumn 6 will not ripen before Winter.'],
    tip: 'A pumpkin planted on Autumn 1 ripens on Autumn 9. Do not waste the slot after that — plant cabbage instead.',
  },
  Winter: {
    plant: [
      { crop: 'cabbage', why: 'The only crop that fruits in Winter.' },
      { crop: 'sunberry', why: 'The bush fruits in every season, Winter included.' },
    ],
    watch: ['Most crops will not even plant in Winter — check the season list.', 'Rain still comes; snow never stops a cabbage.'],
    tip: 'Winter is for selling, hoarding seeds, and resting the soil: hoe empty plots to rebuild fertility for Spring.',
  },
};

// ---------------------------------------------------------------------------
// Balance notes — the reasoning behind the numbers (for the next pass)
// ---------------------------------------------------------------------------
/**
 * Why the economy is shaped the way it is. These notes are not read
 * by the game; they exist so the next balance pass does not have to
 * re-derive the reasoning from the raw numbers.
 *
 * Starting 40 coins:
 *   A radish cycle is 2 coins in, 2x3 = 6 coins out (at base price),
 *   so the first 40 coins buy ~10 radish cycles and return ~60 coins
 *   in ~4 days of careful play. The player is never stuck, but the
 *   first Sunberry (10 coins) still feels like a decision.
 *
 * Water 45 per can, growth gate 30, bonus 70:
 *   One watering from dry (50 -> 95) is enough for the bonus on day 1,
 *   but a sunny drain of 25 drops it to 70 the next morning — exactly
 *   on the bonus line — and to 45 the morning after, below it. So a
 *   crop needs watering roughly every other day to stay in the bonus
 *   band, and every day to stay safe in a heat wave (drain 40).
 *
 * Prices 80%..130%:
 *   A radish sells for 2..4 coins (base 3). The spread is wide enough
 *   that holding a harvest for a good day matters, narrow enough that
 *   no crop ever becomes a lottery ticket. The seed shop never changes
 *   price — only the market does — so the player's decision is always
 *   "sell now or hold", never "buy now or later".
 *
 * Festival 300 by end of Summer:
 *   28 days of Spring + Summer. A competent garden earns ~15-25 coins
 *   a day from sales once it is running, so 300 is reachable but not
 *   automatic — it rewards a player who plants early and sells often,
 *   and it punishes a player who hoards produce in the pantry.
 *
 * Fertility -8 per harvest, -1 yield below 30:
 *   A plot starts at 80. After 6 harvests it is at 32; the 7th drops
 *   it to 24 and costs a unit of yield. Hoeing the empty plot twice
 *   (+30) restores it. The loop is: harvest ~6 times, rest the plot
 *   for a day or two, repeat. Neglected soil weeds faster (20% vs 12%).
 */
export const BALANCE_NOTES = 'See config.js: starting 40c, radish cycle +4c net, water every other day for bonus, festival 300c by Summer 14.';
