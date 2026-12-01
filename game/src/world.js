// ============================================================================
// Sunnybrook Garden — world.js
// ----------------------------------------------------------------------------
// Pure game logic: the entire garden simulation with no rendering and no
// DOM. Everything in this file is a pure function of (state, arguments)
// plus the seeded RNG — there is no Date.now(), no Math.random(), no
// fetch, no localStorage. That is a hard rule, not a style choice: the
// kit requires two runs of main.ts to be byte-identical, and screenshot
// scripts must be able to re-play a world from (seed, day) and get the
// same garden back.
//
// How the pieces fit together (Builder A scope):
//   config.js   — every tunable number (canvas, water, prices, XP, ...)
//   random.js   — mulberry32 + hashSeed + rngForDay (all randomness)
//   crops.js    — the 8-crop table + growth/economy helpers
//   seasons.js  — seasonOf(day), weatherFor(day, rng), forecast()
//   world.js    — this file: state, actions, endDay, quests, festival
//
// The shared contract (Builders B and C code against this exact API):
//   state = {
//     seed, day: 1, coins: 40, xp: 0, level: 1,
//     plots: [ 24 x { id, bed, col, row, tilled, cropId, stage, growth,
//                     water, fertility, weed, pest, ready } ],
//     seeds: { radish: 2, lettuce: 1, carrot: 1, ... },
//     harvest: { cropId: units, ... },
//     tool: 'can', selectedSeed: 'radish',
//     weather: 'sunny',                 // weather KIND string for today
//     prices: { cropId: coins/unit },   // today's market prices
//     quests: [ { id, text, kind, crop, need, have, reward, done, claimed } ],
//     log: [ strings ], daySummary: null,
//     screen: 'title',
//     festival: { target: 300, seasonIndex: 1, earned: 0,
//                 done: false, claimed: false },
//     stats: { planted: 0, watered: 0, harvested: 0, earned: 0 },
//     muted: false,
//   }
//
// Extra state fields this module maintains (all JSON-safe, all
// documented so a save/load round trip keeps them):
//   version    — CONFIG_VERSION, so a stale save can be spotted.
//   rngState   — uint32 snapshot of the world's long-lived RNG stream.
//   questSeq   — counter that keeps generated quest ids unique.
//   today      — { earned, harvested }: counters for the current day,
//                reset by endDay() and reported in the day summary.
//   ribbons    — names of festival/achievement ribbons earned.
//   wilted     — per-plot boolean, set by endDay() when water < 15.
//
// Per-day randomness: every endDay() derives fresh streams from
// hashSeed3(seed, day, salt) — weather salt 11, prices salt 2, weeds
// salt 3, pests salt 4, quests salt 5 — so each subsystem is
// independent and the whole day is a pure function of (seed, day).
//
// Tool gating: only waterPlot() hard-gates on the current tool
// (state.tool must be 'can'), because the contract says so. The other
// actions are called by the UI with the matching tool already selected,
// and world.js accepts them regardless of state.tool so a screenshot
// script can call them directly without first faking a toolbar click.
// ============================================================================

import {
  CANVAS_WIDTH,
  CANVAS_HEIGHT,
  PLOT_COUNT,
  PLOTS_PER_BED,
  BED_COUNT,
  DAYS_PER_SEASON,
  STARTING_COINS,
  STARTING_XP,
  STARTING_LEVEL,
  STARTING_TOOL,
  STARTING_SEED,
  STARTING_SEEDS,
  PLOT_START_WATER,
  PLOT_START_FERTILITY,
  WATER_MIN,
  WATER_MAX,
  WATER_PER_CAN,
  WATER_WILT_BELOW,
  FERTILITY_MIN,
  FERTILITY_MAX,
  FERTILITY_PER_HARVEST,
  FERTILITY_LOW_BELOW,
  FERTILITY_LOW_YIELD_PENALTY,
  FERTILITY_PER_HOE,
  YIELD_MIN,
  WEED_CHANCE,
  WEED_CHANCE_LOW_FERTILITY_BONUS,
  FERTILITY_WEED_LOW_BELOW,
  PEST_CHANCE,
  MAX_PESTS,
  PRICE_FLUX_MIN,
  PRICE_FLUX_MAX,
  PRICE_MIN,
  XP_PER_HARVEST,
  XP_PER_QUEST,
  XP_PER_PLANT,
  XP_PER_WATER,
  XP_BASE,
  XP_PER_LEVEL_STEP,
  MAX_LEVEL,
  FESTIVAL_BONUS_COINS,
  FESTIVAL_BONUS_XP,
  FESTIVAL_TARGET_COINS,
  FESTIVAL_SEASON_INDEX,
  FESTIVAL_REWARD_NAME,
  MAX_ACTIVE_QUESTS,
  LOG_MAX_LINES,
  SUMMARY_MAX_EVENTS,
  STARTING_SCREEN,
  CONFIG_VERSION,
  RIBBONS,
} from './config.js';
import { RNG, hashSeed3, rngForDay, clamp } from './random.js';
import {
  CROPS,
  getCrop,
  isCropId,
  cropsForSeason,
  growthPerDay,
  daysToMature,
  stageForGrowth,
  stageName,
  isReady,
  harvestInventoryValue,
} from './crops.js';
import {
  seasonOf,
  weatherFor,
  describeWeather,
  applyWeatherToWater,
  dayLabel,
  daysUntilFestival,
} from './seasons.js';

// Re-export the shared pieces Builders B and C import from here so
// there is exactly one import path for the contract surface.
export { CROPS } from './crops.js';
export { seasonOf, weatherFor } from './seasons.js';
export { getCrop, cropsForSeason } from './crops.js';

// ---------------------------------------------------------------------------
// Small internal helpers
// ---------------------------------------------------------------------------

/**
 * Is `plotIdx` a valid plot index (0..23)?
 * Every public action validates its index through this first, so an
 * out-of-range click can never crash the game — it returns a friendly
 * { ok: false } instead.
 */
function isValidPlotIdx(state, plotIdx) {
  return (
    Number.isInteger(plotIdx) &&
    plotIdx >= 0 &&
    plotIdx < (state.plots ? state.plots.length : PLOT_COUNT)
  );
}

/**
 * Append a line to the in-game log, keeping at most LOG_MAX_LINES.
 * The log is newest-last; the renderer shows the tail. Oldest lines
 * drop off the front so a long session never grows the save file.
 */
function pushLog(state, msg) {
  if (!Array.isArray(state.log)) state.log = [];
  state.log.push(String(msg));
  while (state.log.length > LOG_MAX_LINES) state.log.shift();
}

/**
 * Compute the level a total XP amount corresponds to.
 * Level 1 is 0..39 XP; each further level costs XP_BASE +
 * (level-1) * XP_PER_LEVEL_STEP more than the last (40, 50, 60, ...).
 * Capped at MAX_LEVEL so the curve can never run away.
 *
 * @param {number} xp - Total XP earned.
 * @returns {number} Level 1..MAX_LEVEL.
 */
export function levelForXp(xp) {
  let level = 1;
  let remaining = Math.max(0, Math.floor(xp) || 0);
  let cost = XP_BASE;
  while (remaining >= cost && level < MAX_LEVEL) {
    remaining -= cost;
    level += 1;
    cost = XP_BASE + (level - 1) * XP_PER_LEVEL_STEP;
  }
  return level;
}

/**
 * XP still needed to reach the next level from the current total.
 * @param {Object} state - World state.
 * @returns {number} XP to the next level (0 at max level).
 */
export function xpToNextLevel(state) {
  if (state.level >= MAX_LEVEL) return 0;
  const cost = XP_BASE + (state.level - 1) * XP_PER_LEVEL_STEP;
  // XP already banked towards this level:
  let banked = state.xp;
  let lvl = 1;
  let c = XP_BASE;
  while (lvl < state.level) {
    banked -= c;
    lvl += 1;
    c = XP_BASE + (lvl - 1) * XP_PER_LEVEL_STEP;
  }
  return Math.max(0, cost - banked);
}

/**
 * Grant XP and apply any level-ups. Level-up lines go to the log and
 * to the optional `events` array (used by endDay to surface them in
 * the day summary). Returns the new level.
 */
function gainXp(state, amount, events) {
  if (!amount || amount <= 0) return state.level;
  state.xp = (state.xp || 0) + amount;
  const newLevel = levelForXp(state.xp);
  if (newLevel > state.level) {
    const oldLevel = state.level;
    state.level = newLevel;
    const msg = `🎉 Level up! You are now level ${newLevel} (was ${oldLevel}).`;
    pushLog(state, msg);
    if (events) events.push(msg);
  }
  return state.level;
}

/**
 * Roll today's market price for one crop from a seeded RNG.
 * price = round(base * (0.8 + rng * 0.5)) — i.e. 80%..130% of base —
 * floored at PRICE_MIN so no crop is ever worthless. The RNG is drawn
 * from the per-day stream, so prices are deterministic per (seed, day).
 */
function rollPrice(crop, rng) {
  const flux = PRICE_FLUX_MIN + rng.next() * (PRICE_FLUX_MAX - PRICE_FLUX_MIN);
  return Math.max(PRICE_MIN, Math.round(crop.sell * flux));
}

/**
 * Compute the full price table for a day from its seeded stream.
 * Used by createWorld (day 1) and by endDay (each new day).
 */
function computePrices(seed, day) {
  const rng = rngForDay(seed, day, 2);
  const prices = {};
  for (const crop of CROPS) prices[crop.id] = rollPrice(crop, rng);
  return prices;
}

/**
 * Build one fresh plot. `bed` is the bed (0..7), `col` the position in
 * the bed (0..2); `row` mirrors `bed` for renderers that think in rows.
 */
function createPlot(id) {
  const bed = Math.floor(id / PLOTS_PER_BED);
  const col = id % PLOTS_PER_BED;
  return {
    id,
    bed,
    col,
    row: bed,
    tilled: false,
    cropId: null,
    stage: 0,
    growth: 0,
    water: PLOT_START_WATER,
    fertility: PLOT_START_FERTILITY,
    weed: false,
    pest: false,
    ready: false,
    wilted: false,
    regrown: false,
  };
}

// ---------------------------------------------------------------------------
// World creation
// ---------------------------------------------------------------------------

/**
 * Create a brand-new garden.
 *
 * A fresh world: day 1 (Spring 1, Year 1), 40 coins, level 1, 24
 * untilled plots, a starter handful of seeds (radish x2, lettuce x1,
 * carrot x1), the watering can selected, three opening quests, today's
 * weather and prices rolled from the seed, and a welcome log line.
 *
 * @param {number} [seed=1] - World seed. Any integer; same seed means
 *   the same weather, prices, weeds and quests on the same day.
 * @returns {Object} A fresh world state (see the header for the shape).
 */
export function createWorld(seed = 1) {
  const worldSeed = Number.isInteger(seed) ? seed : 1;
  const day = 1;
  const weather = weatherFor(day, rngForDay(worldSeed, day, 11));
  const plots = [];
  for (let i = 0; i < PLOT_COUNT; i++) plots.push(createPlot(i));

  const state = {
    version: CONFIG_VERSION,
    seed: worldSeed,
    day,
    coins: STARTING_COINS,
    xp: STARTING_XP,
    level: STARTING_LEVEL,
    plots,
    seeds: { ...STARTING_SEEDS },
    harvest: {},
    tool: STARTING_TOOL,
    selectedSeed: STARTING_SEED,
    weather: weather.kind,
    prices: computePrices(worldSeed, day),
    quests: [],
    log: [],
    daySummary: null,
    screen: STARTING_SCREEN,
    festival: {
      target: FESTIVAL_TARGET_COINS,
      seasonIndex: FESTIVAL_SEASON_INDEX, // 1 = Summer: judged at Summer's end
      earned: 0,
      done: false,
      claimed: false,
      missed: false,
    },
    stats: { planted: 0, watered: 0, harvested: 0, earned: 0 },
    muted: false,
    // Internal bookkeeping (JSON-safe, kept across save/load):
    rngState: hashSeed3(worldSeed, day, 7),
    questSeq: 0,
    today: { earned: 0, harvested: 0 },
    ribbons: [],
  };

  // Opening quests: three of them, drawn deterministically from the
  // hand-written list so every new garden starts with the same trio
  // for a given seed — the first quest is always the radish tutorial.
  state.quests = initialQuests(state);

  pushLog(state, '🌻 Welcome to Sunnybrook Garden!');
  pushLog(state, `Day 1 — ${dayLabel(1)}. The soil is waiting. Hoe a plot, plant a seed, and water it.`);
  pushLog(state, `Today's weather: ${weather.icon} ${weather.label}. ${weather.desc}`);
  return state;
}

/**
 * Human-readable one-line summary of a plot, for log lines and for
 * screenshot scripts that want to print the garden as text.
 * e.g. "Plot 7: Ruby Radish, stage 2, growth 62%, water 45, ready"
 */
export function plotSummary(state, plotIdx) {
  if (!isValidPlotIdx(state, plotIdx)) return `Plot ${plotIdx}: (invalid)`;
  const p = state.plots[plotIdx];
  const bits = [`Plot ${p.id}`];
  bits.push(p.tilled ? 'tilled' : 'untilled');
  if (p.cropId) {
    const crop = getCrop(p.cropId);
    bits.push(crop ? crop.name : p.cropId);
    bits.push(`stage ${p.stage}`);
    bits.push(`growth ${Math.round(p.growth * 100)}%`);
    if (p.ready) bits.push('READY');
    if (p.regrown) bits.push('regrown');
  } else {
    bits.push('empty');
  }
  bits.push(`water ${p.water}`);
  bits.push(`fertility ${p.fertility}`);
  if (p.weed) bits.push('WEED');
  if (p.pest) bits.push('PEST');
  if (p.wilted) bits.push('wilted');
  return bits.join(', ');
}

// ---------------------------------------------------------------------------
// Actions — plant / water / hoe / clear / harvest
// ---------------------------------------------------------------------------

/**
 * Plant a seed in a plot.
 *
 * Checks, in order (first failure wins, with a message that says why):
 *   1. valid plot index
 *   2. plot is tilled (hoe it first)
 *   3. plot is empty (no crop already growing)
 *   4. crop id is known
 *   5. the crop grows in the current season
 *   6. the player owns at least one seed packet of that crop
 *
 * On success: the seed packet is consumed, the plot holds the crop at
 * growth 0 / stage 0, stats.planted and XP tick up, plant quests
 * progress, and a log line is written.
 *
 * @param {Object} state - World state.
 * @param {number} plotIdx - Plot index 0..23.
 * @param {string} cropId - Crop id to plant.
 * @returns {{ok: boolean, msg: string}}
 */
export function plantCrop(state, plotIdx, cropId) {
  if (!isValidPlotIdx(state, plotIdx)) {
    return { ok: false, msg: `There is no plot ${plotIdx}.` };
  }
  const plot = state.plots[plotIdx];
  const crop = getCrop(cropId);
  if (!crop) return { ok: false, msg: `Unknown crop "${cropId}".` };
  if (!plot.tilled) {
    return { ok: false, msg: `Plot ${plotIdx} is not tilled yet — hoe it first.` };
  }
  if (plot.cropId) {
    const existing = getCrop(plot.cropId);
    return { ok: false, msg: `Plot ${plotIdx} already has ${existing ? existing.name : plot.cropId} growing.` };
  }
  const season = seasonOf(state.day);
  if (!crop.seasons.includes(season.name)) {
    return {
      ok: false,
      msg: `${crop.name} does not grow in ${season.name} (grows in ${crop.seasons.join(', ')}).`,
    };
  }
  const owned = state.seeds[cropId] || 0;
  if (owned <= 0) {
    return { ok: false, msg: `No ${crop.name} seeds left — buy some from the seed shop.` };
  }

  state.seeds[cropId] = owned - 1;
  plot.cropId = crop.id;
  plot.growth = 0;
  plot.stage = 0;
  plot.ready = false;
  plot.regrown = false;
  plot.wilted = false;
  state.stats.planted += 1;
  gainXp(state, XP_PER_PLANT);
  updateQuestProgress(state, 'plant', crop.id, 1);
  const msg = `Planted ${crop.name} in plot ${plotIdx}.`;
  pushLog(state, `🌱 ${msg}`);
  return { ok: true, msg };
}

/**
 * Water a plot with the watering can.
 *
 * Contract: requires state.tool === 'can' (the watering can must be
 * the selected tool). Water rises by WATER_PER_CAN (45), capped at 100.
 * Works on any plot — empty or planted, tilled or not — because wet
 * soil is wet soil; the interesting case is a planted crop, which is
 * what the growth rule reads at endDay. Each watering ticks
 * stats.watered, grants 1 XP, and progresses water quests.
 *
 * @param {Object} state - World state.
 * @param {number} plotIdx - Plot index 0..23.
 * @returns {{ok: boolean, msg: string}}
 */
export function waterPlot(state, plotIdx) {
  if (!isValidPlotIdx(state, plotIdx)) {
    return { ok: false, msg: `There is no plot ${plotIdx}.` };
  }
  if (state.tool !== 'can') {
    return { ok: false, msg: 'Select the watering can first (tool: can).' };
  }
  const plot = state.plots[plotIdx];
  const before = plot.water;
  plot.water = clamp(plot.water + WATER_PER_CAN, WATER_MIN, WATER_MAX);
  if (plot.water < WATER_WILT_BELOW) plot.wilted = plot.water < WATER_WILT_BELOW;
  else plot.wilted = false;
  state.stats.watered += 1;
  gainXp(state, XP_PER_WATER);
  updateQuestProgress(state, 'water', null, 1);
  const crop = plot.cropId ? getCrop(plot.cropId) : null;
  const what = crop ? `${crop.name} in plot ${plotIdx}` : `plot ${plotIdx}`;
  const msg = `Watered ${what} (${before} → ${plot.water}).`;
  pushLog(state, `💧 ${msg}`);
  return { ok: true, msg };
}

/**
 * Hoe a plot.
 *
 * Two modes, both free:
 *   1. Untilled + empty -> till it. A tilled plot can be planted in.
 *   2. Tilled + empty  -> turn the soil: +15 fertility (the free
 *      "compost" action). Tired soil recovers without spending coins.
 * A plot with a crop growing in it cannot be hoed — use the sickle
 * to clear it first if you really want the plot back.
 *
 * @param {Object} state - World state.
 * @param {number} plotIdx - Plot index 0..23.
 * @returns {{ok: boolean, msg: string}}
 */
export function hoePlot(state, plotIdx) {
  if (!isValidPlotIdx(state, plotIdx)) {
    return { ok: false, msg: `There is no plot ${plotIdx}.` };
  }
  const plot = state.plots[plotIdx];
  if (plot.cropId) {
    const crop = getCrop(plot.cropId);
    return { ok: false, msg: `Plot ${plotIdx} has ${crop ? crop.name : plot.cropId} growing — clear it with the sickle first.` };
  }
  if (!plot.tilled) {
    plot.tilled = true;
    const msg = `Tilled plot ${plotIdx}. Ready for planting.`;
    pushLog(state, `🪓 ${msg}`);
    return { ok: true, msg };
  }
  // Already tilled and empty: restore fertility.
  const before = plot.fertility;
  plot.fertility = clamp(plot.fertility + FERTILITY_PER_HOE, FERTILITY_MIN, FERTILITY_MAX);
  const msg = `Turned the soil on plot ${plotIdx} (fertility ${before} → ${plot.fertility}).`;
  pushLog(state, `🪓 ${msg}`);
  return { ok: true, msg };
}

/**
 * Clear a plot with the sickle.
 *
 * Priority order (first match wins):
 *   1. Weed present  -> remove the weed. Growth resumes tomorrow.
 *   2. Pest present  -> remove the pest. Growth resumes tomorrow.
 *   3. Crop growing but not ready -> clear the crop (the plot is
 *      freed; the crop is lost — no refund, no harvest).
 *   4. Ready crop    -> refused: a ready crop must be harvested with
 *      the basket (harvestPlot), not destroyed with the sickle.
 *   5. Nothing to clear -> refused with a plain message.
 * A perennial (Sunberry Bush) is removed by this same action — it is
 * the only way to free a bush's plot.
 *
 * @param {Object} state - World state.
 * @param {number} plotIdx - Plot index 0..23.
 * @returns {{ok: boolean, msg: string}}
 */
export function clearPlot(state, plotIdx) {
  if (!isValidPlotIdx(state, plotIdx)) {
    return { ok: false, msg: `There is no plot ${plotIdx}.` };
  }
  const plot = state.plots[plotIdx];
  if (plot.weed) {
    plot.weed = false;
    const msg = `Cleared weeds from plot ${plotIdx}.`;
    pushLog(state, `✂️ ${msg}`);
    return { ok: true, msg };
  }
  if (plot.pest) {
    plot.pest = false;
    const msg = `Cleared pests from plot ${plotIdx}.`;
    pushLog(state, `✂️ ${msg}`);
    return { ok: true, msg };
  }
  if (plot.cropId) {
    const crop = getCrop(plot.cropId);
    if (plot.ready) {
      return { ok: false, msg: `${crop ? crop.name : 'The crop'} in plot ${plotIdx} is ready — harvest it with the basket instead.` };
    }
    const name = crop ? crop.name : plot.cropId;
    plot.cropId = null;
    plot.growth = 0;
    plot.stage = 0;
    plot.ready = false;
    plot.regrown = false;
    const msg = `Cleared the young ${name} from plot ${plotIdx}.`;
    pushLog(state, `✂️ ${msg}`);
    return { ok: true, msg };
  }
  return { ok: false, msg: `Plot ${plotIdx} is already clear — nothing to sickle.` };
}

/**
 * Harvest a ready crop with the basket.
 *
 * Only a crop with growth >= 1 (ready) can be harvested. The yield is
 * the crop's base yield, minus 1 when the plot's fertility is below 30
 * (minimum 1 unit). Harvesting costs the plot 8 fertility. The produce
 * goes into state.harvest (the pantry), NOT straight to coins — the
 * player sells it at the market price with sellHarvest()/sellAllHarvest().
 *
 * Perennials (Sunberry Bush) stay planted: after a harvest the bush
 * drops to stage 1, growth 0, regrown = true, and fruits again after
 * 3 watered days. Every other crop is removed from the plot.
 *
 * Side effects: +2 XP, stats.harvested += qty, state.today.harvested
 * += qty, harvest-quest progress, and a log line.
 *
 * @param {Object} state - World state.
 * @param {number} plotIdx - Plot index 0..23.
 * @returns {{ok: boolean, msg: string, cropId?: string, qty?: number}}
 */
export function harvestPlot(state, plotIdx) {
  if (!isValidPlotIdx(state, plotIdx)) {
    return { ok: false, msg: `There is no plot ${plotIdx}.` };
  }
  const plot = state.plots[plotIdx];
  if (!plot.cropId) {
    return { ok: false, msg: `Plot ${plotIdx} is empty — nothing to harvest.` };
  }
  const crop = getCrop(plot.cropId);
  if (!crop) {
    return { ok: false, msg: `Plot ${plotIdx} holds an unknown crop.` };
  }
  if (!plot.ready || !isReady(plot.growth)) {
    const pct = Math.round(plot.growth * 100);
    return { ok: false, msg: `${crop.name} in plot ${plotIdx} is not ready yet (stage ${plot.stage}, ${pct}% grown).` };
  }

  // Yield: base yield, -1 on tired soil (fertility < 30), never below 1.
  let qty = crop.yield;
  let tired = false;
  if (plot.fertility < FERTILITY_LOW_BELOW) {
    qty = Math.max(YIELD_MIN, qty - FERTILITY_LOW_YIELD_PENALTY);
    tired = true;
  }

  state.harvest[crop.id] = (state.harvest[crop.id] || 0) + qty;
  state.stats.harvested += qty;
  state.today.harvested += qty;
  plot.fertility = clamp(plot.fertility - FERTILITY_PER_HARVEST, FERTILITY_MIN, FERTILITY_MAX);
  gainXp(state, XP_PER_HARVEST);
  updateQuestProgress(state, 'harvest', crop.id, qty);

  let msg;
  if (crop.perennial) {
    // Perennial: the bush stays. Back to stage 1, growth 0, and the
    // next fruiting uses the shorter regrow cycle (3 days).
    plot.growth = 0;
    plot.stage = 1;
    plot.ready = false;
    plot.regrown = true;
    msg = `Harvested ${qty}x ${crop.name} from plot ${plotIdx}. The bush stays and will fruit again in ${crop.regrowDays || 3} days.`;
  } else {
    plot.cropId = null;
    plot.growth = 0;
    plot.stage = 0;
    plot.ready = false;
    plot.regrown = false;
    msg = `Harvested ${qty}x ${crop.name} from plot ${plotIdx}.`;
  }
  if (tired) msg += ' (Tired soil: -1 yield. Hoe the empty plot to restore fertility.)';
  pushLog(state, `🧺 ${msg}`);
  return { ok: true, msg, cropId: crop.id, qty };
}

// ---------------------------------------------------------------------------
// Economy — seeds and selling
// ---------------------------------------------------------------------------

/**
 * Buy seed packets from the seed shop.
 *
 * Cost is qty x the crop's seedCost, paid in coins. There is no bulk
 * discount and no stock limit — the shop always has seeds, the only
 * gate is the player's coin purse. Buying never fails silently: an
 * unknown crop, a non-positive qty, or too few coins all return
 * { ok: false } with the reason.
 *
 * @param {Object} state - World state.
 * @param {string} cropId - Crop id to buy seeds for.
 * @param {number} qty - Number of packets (integer >= 1).
 * @returns {{ok: boolean, msg: string}}
 */
export function buySeeds(state, cropId, qty) {
  const crop = getCrop(cropId);
  if (!crop) return { ok: false, msg: `Unknown crop "${cropId}".` };
  const n = Math.floor(qty);
  if (!Number.isFinite(n) || n < 1) {
    return { ok: false, msg: 'Buy at least 1 seed packet.' };
  }
  const cost = n * crop.seedCost;
  if (state.coins < cost) {
    return { ok: false, msg: `Not enough coins: ${n}x ${crop.name} seeds cost ${cost} coins, you have ${state.coins}.` };
  }
  state.coins -= cost;
  state.seeds[crop.id] = (state.seeds[crop.id] || 0) + n;
  const msg = `Bought ${n}x ${crop.name} seeds for ${cost} coins.`;
  pushLog(state, `🛒 ${msg}`);
  return { ok: true, msg };
}

/**
 * Sell some of the harvested produce at today's market price.
 *
 * The price is state.prices[cropId] — the daily fluctuating price set
 * by endDay(), not the base sell price. Earnings count towards
 * stats.earned, today's earnings, the festival total (while the
 * festival is still running, i.e. Spring/Summer), and earn-quests.
 *
 * @param {Object} state - World state.
 * @param {string} cropId - Crop id to sell.
 * @param {number} qty - Units to sell (integer >= 1).
 * @returns {{ok: boolean, msg: string, earned?: number}}
 */
export function sellHarvest(state, cropId, qty) {
  const crop = getCrop(cropId);
  if (!crop) return { ok: false, msg: `Unknown crop "${cropId}".` };
  const n = Math.floor(qty);
  if (!Number.isFinite(n) || n < 1) {
    return { ok: false, msg: 'Sell at least 1 unit.' };
  }
  const owned = state.harvest[cropId] || 0;
  if (owned < n) {
    return { ok: false, msg: `You only have ${owned}x ${crop.name} to sell.` };
  }
  const price = state.prices[cropId] ?? crop.sell;
  const earned = n * price;
  state.harvest[cropId] = owned - n;
  if (state.harvest[cropId] <= 0) delete state.harvest[cropId];
  state.coins += earned;
  state.stats.earned += earned;
  state.today.earned += earned;
  addFestivalEarnings(state, earned);
  updateQuestProgress(state, 'earn', null, earned);
  const msg = `Sold ${n}x ${crop.name} for ${earned} coins (${price} each).`;
  pushLog(state, `💰 ${msg}`);
  return { ok: true, msg, earned };
}

/**
 * Sell the entire pantry at today's prices, one crop at a time.
 * Returns the total earned and a per-crop breakdown, so the renderer
 * can show "Sold 4x Radish (12c), 2x Carrot (10c) — 22 coins total".
 * Selling an empty pantry is not an error: it returns earned 0 and
 * an empty lines array.
 *
 * @param {Object} state - World state.
 * @returns {{earned: number, lines: Array<{cropId: string, qty: number, price: number, earned: number}>}}
 */
export function sellAllHarvest(state) {
  const lines = [];
  let total = 0;
  // Copy the keys first: sellHarvest deletes entries as it goes.
  const ids = Object.keys(state.harvest || {});
  for (const cropId of ids) {
    const qty = state.harvest[cropId] || 0;
    if (qty <= 0) continue;
    const price = state.prices[cropId] ?? (getCrop(cropId) || {}).sell ?? 0;
    const res = sellHarvest(state, cropId, qty);
    if (res.ok) {
      lines.push({ cropId, qty, price, earned: res.earned });
      total += res.earned;
    }
  }
  if (total > 0) {
    pushLog(state, `💰 Sold the whole harvest for ${total} coins.`);
  }
  return { earned: total, lines };
}

/**
 * Add sold coins to the festival total, but only while the festival
 * is still winnable: Spring and Summer (season index <= 1), and only
 * while it has not already been won. Autumn sales are too late.
 */
function addFestivalEarnings(state, earned) {
  const fest = state.festival;
  if (!fest || fest.done) return;
  const season = seasonOf(state.day);
  if (season.index <= FESTIVAL_SEASON_INDEX) {
    fest.earned += earned;
  }
}

// ---------------------------------------------------------------------------
// Quests
// ---------------------------------------------------------------------------

/**
 * Hand-written quest templates. Each template is a function of nothing —
 * a fixed goal with a fixed reward — and the generator picks from them
 * first (in shuffled seed order) before falling back to generated
 * quests. The list is deliberately generous: 12 templates across the
 * four quest kinds, so the early game always has something sensible
 * to do and the late game still sees fresh goals.
 *
 * Quest kinds:
 *   harvest — harvest N units of a specific crop (or any crop)
 *   plant   — plant N seeds (of a specific crop, or any crop)
 *   water   — water N plots
 *   earn    — earn N coins from selling harvests
 *
 * A quest object in state.quests always has:
 *   { id, text, kind, crop (id or null), need, have, reward, done, claimed }
 * `crop: null` means "any crop" (plant/earn quests use it; harvest
 * quests usually name a crop). `have` counts progress; `done` flips
 * when have >= need; `claimed` flips when the reward is paid out.
 */
export const QUEST_TEMPLATES = [
  { kind: 'harvest', crop: 'radish', need: 4, reward: 15, text: 'Harvest 4 Ruby Radishes' },
  { kind: 'harvest', crop: 'carrot', need: 3, reward: 15, text: 'Harvest 3 Carrots' },
  { kind: 'harvest', crop: 'lettuce', need: 3, reward: 15, text: 'Harvest 3 Lettuce Leaves' },
  { kind: 'harvest', crop: 'tomato', need: 2, reward: 20, text: 'Harvest 2 Sun Tomatoes' },
  { kind: 'harvest', crop: 'corn', need: 2, reward: 25, text: 'Harvest 2 Golden Corn' },
  { kind: 'harvest', crop: 'pumpkin', need: 1, reward: 30, text: 'Harvest 1 Moon Pumpkin' },
  { kind: 'harvest', crop: 'cabbage', need: 2, reward: 18, text: 'Harvest 2 Cabbages' },
  { kind: 'harvest', crop: 'sunberry', need: 2, reward: 25, text: 'Harvest 2 Sunberries' },
  { kind: 'harvest', crop: null, need: 5, reward: 15, text: 'Harvest 5 crops of any kind' },
  { kind: 'plant', crop: null, need: 6, reward: 12, text: 'Plant 6 seeds' },
  { kind: 'plant', crop: 'radish', need: 4, reward: 10, text: 'Plant 4 Ruby Radishes' },
  { kind: 'water', crop: null, need: 10, reward: 10, text: 'Water 10 plots' },
  { kind: 'water', crop: null, need: 20, reward: 18, text: 'Water 20 plots' },
  { kind: 'earn', crop: null, need: 50, reward: 20, text: 'Earn 50 coins from selling harvests' },
  { kind: 'earn', crop: null, need: 100, reward: 30, text: 'Earn 100 coins from selling harvests' },
  { kind: 'earn', crop: null, need: 200, reward: 45, text: 'Earn 200 coins from selling harvests' },
  { kind: 'harvest', crop: 'radish', need: 8, reward: 25, text: 'Harvest 8 Ruby Radishes' },
  { kind: 'harvest', crop: 'tomato', need: 4, reward: 30, text: 'Harvest 4 Sun Tomatoes' },
  { kind: 'harvest', crop: 'pumpkin', need: 2, reward: 40, text: 'Harvest 2 Moon Pumpkins' },
  { kind: 'plant', crop: 'sunberry', need: 1, reward: 25, text: 'Plant 1 Sunberry Bush' },
  { kind: 'plant', crop: 'cabbage', need: 3, reward: 18, text: 'Plant 3 Cabbages' },
  { kind: 'water', crop: null, need: 30, reward: 25, text: 'Water 30 plots' },
  { kind: 'earn', crop: null, need: 300, reward: 60, text: 'Earn 300 coins from selling harvests' },
  { kind: 'harvest', crop: null, need: 10, reward: 25, text: 'Harvest 10 crops of any kind' },
];

/**
 * Build a quest object from a template, with a unique id.
 * @param {Object} template - One QUEST_TEMPLATES entry.
 * @param {string} id - Unique quest id.
 * @returns {Object} Quest object for state.quests.
 */
function questFromTemplate(template, id) {
  return {
    id,
    text: template.text,
    kind: template.kind,
    crop: template.crop || null,
    need: template.need,
    have: 0,
    reward: template.reward,
    done: false,
    claimed: false,
  };
}

/**
 * Generate one fresh quest for the world, deterministically.
 *
 * Strategy: walk the hand-written templates in a seeded shuffle and
 * take the first one that is not already active (same kind+crop+need)
 * and not already completed-and-claimed in this world's history. When
 * the templates are exhausted, generate a scaled quest: pick a kind,
 * pick a crop the player could plausibly grow, scale `need` with the
 * player's level, and price the reward from the crop's value. The id
 * comes from state.questSeq, so ids are unique even across saves.
 *
 * @param {Object} state - World state.
 * @param {RNG} rng - Seeded RNG (per-day stream from endDay).
 * @returns {Object|null} A new quest, or null if nothing can be made.
 */
export function generateQuest(state, rng) {
  const stream = rng || new RNG(hashSeed3(state.seed, state.day, 5));
  const activeKeys = new Set(
    state.quests.filter((q) => !q.claimed).map((q) => `${q.kind}:${q.crop || '*'}:${q.need}`),
  );
  const doneKeys = new Set(
    state.quests.filter((q) => q.claimed).map((q) => `${q.kind}:${q.crop || '*'}:${q.need}`),
  );

  // 1) Hand-written templates first, in seeded shuffle order.
  const shuffled = stream.shuffle(QUEST_TEMPLATES);
  for (const template of shuffled) {
    const key = `${template.kind}:${template.crop || '*'}:${template.need}`;
    if (activeKeys.has(key) || doneKeys.has(key)) continue;
    state.questSeq += 1;
    const id = `q-${template.kind}-${template.crop || 'any'}-${template.need}-${state.questSeq}`;
    return questFromTemplate(template, id);
  }

  // 2) Templates exhausted: generate a scaled quest.
  //    Scale with level so a level-10 garden is not asked to water 10 plots.
  const level = state.level || 1;
  const kinds = ['harvest', 'plant', 'water', 'earn'];
  const kind = stream.pick(kinds);
  state.questSeq += 1;
  const id = `q-gen-${kind}-${state.questSeq}`;

  if (kind === 'harvest') {
    const crop = stream.pick(CROPS);
    const need = Math.min(2 + level, 2 + Math.floor(stream.next() * 4) + level);
    const reward = Math.max(10, Math.round(crop.sell * need * 0.9));
    return {
      id,
      text: `Harvest ${need} ${crop.name}${need > 1 ? 's' : ''}`,
      kind, crop: crop.id, need, have: 0, reward, done: false, claimed: false,
    };
  }
  if (kind === 'plant') {
    const need = 4 + level * 2;
    return {
      id, text: `Plant ${need} seeds`, kind, crop: null,
      need, have: 0, reward: 10 + level * 2, done: false, claimed: false,
    };
  }
  if (kind === 'water') {
    const need = 10 + level * 5;
    return {
      id, text: `Water ${need} plots`, kind, crop: null,
      need, have: 0, reward: 10 + level * 2, done: false, claimed: false,
    };
  }
  // earn
  const need = 50 + level * 25;
  return {
    id, text: `Earn ${need} coins from selling harvests`, kind, crop: null,
    need, have: 0, reward: 15 + level * 3, done: false, claimed: false,
  };
}

/**
 * The three opening quests of a new world. Deterministic per seed:
 * the first is always the radish tutorial (harvest 4 radishes), the
 * other two are drawn from the templates in seeded order. A new
 * garden always starts with exactly MAX_ACTIVE_QUESTS quests.
 */
function initialQuests(state) {
  const stream = rngForDay(state.seed, 1, 5);
  const quests = [];
  state.questSeq += 1;
  quests.push(questFromTemplate(QUEST_TEMPLATES[0], `q-harvest-radish-4-${state.questSeq}`));
  const rest = stream.shuffle(QUEST_TEMPLATES.slice(1));
  for (const template of rest) {
    if (quests.length >= MAX_ACTIVE_QUESTS) break;
    const key = `${template.kind}:${template.crop || '*'}:${template.need}`;
    if (quests.some((q) => `${q.kind}:${q.crop || '*'}:${q.need}` === key)) continue;
    state.questSeq += 1;
    quests.push(questFromTemplate(template, `q-${template.kind}-${template.crop || 'any'}-${template.need}-${state.questSeq}`));
  }
  return quests;
}

/**
 * Feed progress into every matching active quest.
 * Called by plantCrop ('plant'), waterPlot ('water'), harvestPlot
 * ('harvest', with the crop id) and sellHarvest ('earn', with coins).
 * A quest flips to done the moment have reaches need, and a log line
 * announces it. Claimed quests never progress again.
 */
function updateQuestProgress(state, kind, cropId, amount) {
  if (!amount || amount <= 0) return;
  for (const quest of state.quests) {
    if (quest.claimed || quest.done) continue;
    if (quest.kind !== kind) continue;
    if (quest.crop && cropId && quest.crop !== cropId) continue;
    quest.have = Math.min(quest.need, quest.have + amount);
    if (quest.have >= quest.need) {
      quest.done = true;
      pushLog(state, `✅ Quest complete: ${quest.text} — claim ${quest.reward} coins!`);
    }
  }
}

/**
 * Claim a completed quest's reward: coins + XP_PER_QUEST xp.
 * The quest must exist, be done, and not already be claimed. Claiming
 * removes nothing from the list — the quest stays visible with
 * claimed: true — but frees its slot: endDay() generates a fresh
 * quest whenever fewer than MAX_ACTIVE_QUESTS are active.
 *
 * @param {Object} state - World state.
 * @param {string} id - Quest id.
 * @returns {{ok: boolean, msg: string}}
 */
export function claimQuest(state, id) {
  const quest = state.quests.find((q) => q.id === id);
  if (!quest) return { ok: false, msg: `No quest with id "${id}".` };
  if (quest.claimed) return { ok: false, msg: `Quest "${quest.text}" was already claimed.` };
  if (!quest.done) {
    return { ok: false, msg: `Quest "${quest.text}" is not done yet (${quest.have}/${quest.need}).` };
  }
  quest.claimed = true;
  state.coins += quest.reward;
  gainXp(state, XP_PER_QUEST);
  const msg = `Claimed quest "${quest.text}": +${quest.reward} coins, +${XP_PER_QUEST} XP.`;
  pushLog(state, `🏅 ${msg}`);
  return { ok: true, msg };
}

// ---------------------------------------------------------------------------
// Festival
// ---------------------------------------------------------------------------

/**
 * First-steps tutorial checklist — the five things a new gardener needs
 * to learn, in the order the game teaches them. Each step is derived
 * from live state (no extra flags to keep in sync): tilling is any
 * tilled plot, the rest are lifetime stats counters. Rendered as a
 * strip in the Quests overlay until every step is done; the Almanac's
 * Stats tab shows the same counters in full.
 *
 * @param {Object} state - World state.
 * @returns {{steps: Array<{id: string, label: string, done: boolean}>, allDone: boolean}}
 */
export function firstSteps(state) {
  const stats = (state && state.stats) || {};
  const plots = (state && state.plots) || [];
  const steps = [
    { id: 'till', label: 'Till a plot (Hoe)', done: plots.some((p) => p && p.tilled) },
    { id: 'plant', label: 'Plant a seed', done: (stats.planted || 0) >= 1 },
    { id: 'water', label: 'Water a crop', done: (stats.watered || 0) >= 1 },
    { id: 'harvest', label: 'Harvest a crop', done: (stats.harvested || 0) >= 1 },
    { id: 'sell', label: 'Sell at the Market', done: (stats.earned || 0) >= 1 },
  ];
  return { steps, allDone: steps.every((s) => s.done) };
}

/**
 * Claim the Summer Festival reward.
 * The festival is won (done) when the player earned >= target coins
 * from sales by the end of Summer. Claiming pays +100 coins,
 * +25 XP, and the "Festival Ribbon" (recorded in state.ribbons and
 * the log). Claiming twice, or claiming before the festival is won,
 * both fail cleanly.
 *
 * @param {Object} state - World state.
 * @returns {{ok: boolean, msg: string}}
 */
export function claimFestival(state) {
  const fest = state.festival;
  if (!fest) return { ok: false, msg: 'This garden has no festival.' };
  if (fest.claimed) return { ok: false, msg: 'The Festival Ribbon was already claimed.' };
  if (!fest.done) {
    return { ok: false, msg: `The festival is not won yet — earned ${fest.earned}/${fest.target} coins.` };
  }
  fest.claimed = true;
  state.coins += FESTIVAL_BONUS_COINS;
  gainXp(state, FESTIVAL_BONUS_XP);
  if (!state.ribbons.includes(FESTIVAL_REWARD_NAME)) state.ribbons.push(FESTIVAL_REWARD_NAME);
  const msg = `Festival Ribbon claimed! +${FESTIVAL_BONUS_COINS} coins, +${FESTIVAL_BONUS_XP} XP.`;
  pushLog(state, `🎀 ${msg}`);
  return { ok: true, msg };
}

// ---------------------------------------------------------------------------
// Scoring
// ---------------------------------------------------------------------------

/**
 * The garden's score: coins in the purse, plus the market value of
 * everything in the pantry at today's prices, plus 25 points per
 * level. A single number the renderer can show on the title screen
 * ("Best garden: 1,234") and screenshot scripts can compare across
 * seeds. It deliberately ignores unplanted seeds and unharvested
 * crops — only realised value counts.
 *
 * @param {Object} state - World state.
 * @returns {number} Garden score.
 */
export function gardenScore(state) {
  const coins = state.coins || 0;
  const pantry = harvestInventoryValue(state.harvest || {}, state.prices || {});
  const levelPoints = (state.level || 1) * 25;
  return coins + pantry + levelPoints;
}

// ---------------------------------------------------------------------------
// endDay — the heart of the simulation
// ---------------------------------------------------------------------------

/**
 * End the current day and start the next one.
 *
 * What happens, in order:
 *   1. Today's weather (already in state.weather) drives growth and
 *      water: each planted crop with water >= 30 and no weed/pest
 *      grows by 1/days (x1.25 if water >= 70, x1.1 more on heat);
 *      then every plot's water moves with the weather (rain +60,
 *      otherwise drain 15/25/40). Wilt flags update (water < 15).
 *   2. Weeds roll (~12% per tilled plot, ~20% on tired soil).
 *   3. Pests roll (~8% on one random planted plot, max 3 at once).
 *   4. The festival is judged if today was Summer's last day.
 *   5. The day counter advances; tomorrow's weather and prices are
 *      rolled from the new day's seeded streams.
 *   6. A fresh quest is generated if a slot is free.
 *   7. The summary is stored on state.daySummary and returned.
 *
 * Everything is deterministic: same seed, same day, same actions,
 * same summary — every time, on every machine.
 *
 * @param {Object} state - World state (mutated in place).
 * @returns {Object} Summary:
 *   { day, weather, weatherTomorrow, grew, harvestedToday, earnedToday,
 *     events, seasonChanged, festivalUpdate }
 */
export function endDay(state) {
  const events = [];
  const today = state.day;
  const season = seasonOf(today);
  const weather = describeWeather(state.weather || 'sunny', today, season.name);
  const grew = [];

  // -- 1) Growth + water -----------------------------------------------
  for (const plot of state.plots) {
    if (!plot.cropId) {
      // Empty plot: weather still moves its water (rain wets bare soil).
      plot.water = applyWeatherToWater(plot, weather);
      plot.wilted = plot.water < WATER_WILT_BELOW;
      continue;
    }
    const crop = getCrop(plot.cropId);
    if (!crop) {
      plot.water = applyWeatherToWater(plot, weather);
      continue;
    }
    if (plot.weed) {
      events.push(`🌿 Weeds choked plot ${plot.id} — the ${crop.name} could not grow. Clear them with the sickle.`);
      plot.water = applyWeatherToWater(plot, weather);
      plot.wilted = plot.water < WATER_WILT_BELOW;
      continue;
    }
    if (plot.pest) {
      events.push(`🐛 Pests are eating the ${crop.name} in plot ${plot.id} — growth halted. Clear them with the sickle.`);
      plot.water = applyWeatherToWater(plot, weather);
      plot.wilted = plot.water < WATER_WILT_BELOW;
      continue;
    }
    const gain = growthPerDay(crop, plot, weather.kind);
    if (gain > 0) {
      const before = plot.growth;
      plot.growth = Math.min(1, plot.growth + gain);
      plot.stage = stageForGrowth(plot.growth);
      plot.ready = isReady(plot.growth);
      grew.push(plot.id);
      if (plot.ready && before < 1) {
        events.push(`✨ The ${crop.name} in plot ${plot.id} is ready to harvest!`);
      }
    } else if (plot.water < 30) {
      plot.wilted = plot.water < WATER_WILT_BELOW;
      events.push(`🥀 The ${crop.name} in plot ${plot.id} is thirsty (water ${plot.water}) — it did not grow.`);
    }
    plot.water = applyWeatherToWater(plot, weather);
    plot.wilted = plot.water < WATER_WILT_BELOW;
  }

  // -- 2) Weeds ----------------------------------------------------------
  // One seeded stream for the whole weed roll (salt 3). Each tilled
  // plot without a weed rolls independently: 12% base, 20% on tired
  // soil (fertility < 40). Events are capped so a bad night does not
  // flood the summary with a dozen identical lines.
  const weedRng = rngForDay(state.seed, today, 3);
  let weedEvents = 0;
  for (const plot of state.plots) {
    if (!plot.tilled || plot.weed) continue;
    const chance = WEED_CHANCE + (plot.fertility < FERTILITY_WEED_LOW_BELOW ? WEED_CHANCE_LOW_FERTILITY_BONUS : 0);
    if (weedRng.chance(chance)) {
      plot.weed = true;
      weedEvents += 1;
      if (weedEvents <= 3) events.push(`🌿 Weeds sprouted in plot ${plot.id}.`);
    }
  }
  if (weedEvents > 3) events.push(`🌿 ...and ${weedEvents - 3} more plot(s) grew weeds.`);

  // -- 3) Pests ----------------------------------------------------------
  // One random planted plot per day rolls the 8% pest chance (salt 4),
  // capped at MAX_PESTS active at once. A pest halts growth until the
  // sickle clears it — it never kills the crop outright.
  const planted = state.plots.filter((p) => p.cropId && !p.pest);
  const pestCount = state.plots.filter((p) => p.pest).length;
  if (planted.length > 0 && pestCount < MAX_PESTS) {
    const pestRng = rngForDay(state.seed, today, 4);
    if (pestRng.chance(PEST_CHANCE)) {
      const victim = pestRng.pick(planted);
      if (victim) {
        victim.pest = true;
        const crop = getCrop(victim.cropId);
        events.push(`🐛 Pests appeared on the ${crop ? crop.name : 'crop'} in plot ${victim.id}!`);
      }
    }
  }

  // -- 4) Festival judgement --------------------------------------------
  // If today was the last day of Summer, the festival is decided now:
  // earned >= target wins it (claim the ribbon with claimFestival),
  // otherwise it is missed for this year.
  let festivalUpdate = null;
  const fest = state.festival;
  if (fest && !fest.done && !fest.missed) {
    if (season.index === FESTIVAL_SEASON_INDEX && season.dayInSeason === DAYS_PER_SEASON) {
      if (fest.earned >= fest.target) {
        fest.done = true;
        festivalUpdate = { earned: fest.earned, target: fest.target, done: true, claimed: false, message: `Festival success! You earned ${fest.earned} coins — claim your ${FESTIVAL_REWARD_NAME} (+${FESTIVAL_BONUS_COINS} coins).` };
        events.push(`🎉 ${festivalUpdate.message}`);
        pushLog(state, `🎉 Summer Festival: goal reached (${fest.earned}/${fest.target} coins)!`);
      } else {
        fest.missed = true;
        festivalUpdate = { earned: fest.earned, target: fest.target, done: false, claimed: false, message: `The Summer Festival ended — you earned ${fest.earned}/${fest.target} coins. Better luck next year!` };
        events.push(`🎪 ${festivalUpdate.message}`);
        pushLog(state, `🎪 Summer Festival ended at ${fest.earned}/${fest.target} coins.`);
      }
    } else {
      festivalUpdate = { earned: fest.earned, target: fest.target, done: false, claimed: false, message: null };
    }
  } else if (fest) {
    festivalUpdate = { earned: fest.earned, target: fest.target, done: fest.done, claimed: fest.claimed, message: null };
  }

  // -- 5) Advance the day -----------------------------------------------
  const newDay = today + 1;
  const newSeason = seasonOf(newDay);
  const seasonChanged = newSeason.index !== season.index || newSeason.year !== season.year;
  if (seasonChanged) {
    const msg = `🍂 ${newSeason.name} has arrived (Year ${newSeason.year})!`;
    events.push(msg);
    pushLog(state, msg);
  }
  const tomorrowWeather = weatherFor(newDay, rngForDay(state.seed, newDay, 11));
  state.day = newDay;
  state.weather = tomorrowWeather.kind;
  state.prices = computePrices(state.seed, newDay);
  state.rngState = hashSeed3(state.seed, newDay, 7);

  // -- 6) New quest if a slot is free ------------------------------------
  const activeCount = state.quests.filter((q) => !q.claimed).length;
  if (activeCount < MAX_ACTIVE_QUESTS) {
    const quest = generateQuest(state, rngForDay(state.seed, newDay, 5));
    if (quest) {
      state.quests.push(quest);
      events.push(`📜 New quest: ${quest.text} (reward ${quest.reward} coins)`);
      pushLog(state, `📜 New quest: ${quest.text}`);
    }
  }

  // -- 7) Summary ----------------------------------------------------------
  const summary = {
    day: today,
    weather: weather.kind,
    weatherTomorrow: tomorrowWeather.kind,
    grew,
    harvestedToday: state.today.harvested,
    earnedToday: state.today.earned,
    events: events.slice(0, SUMMARY_MAX_EVENTS),
    seasonChanged,
    festivalUpdate,
  };
  state.today = { earned: 0, harvested: 0 };
  state.daySummary = summary;
  pushLog(
    state,
    `🌙 Day ${today} ended (${dayLabel(today)}, ${weather.icon} ${weather.label}). ` +
      `${grew.length} crop(s) grew. Day ${newDay} will be ${tomorrowWeather.icon} ${tomorrowWeather.label}.`,
  );
  return summary;
}

// ---------------------------------------------------------------------------
// Save / load / clone — JSON-safe, no functions, no class instances
// ---------------------------------------------------------------------------

/**
 * Serialise a world to a JSON string (a save file). The state is
 * plain data by construction, so JSON is a faithful round trip.
 * @param {Object} state - World state.
 * @returns {string} JSON string.
 */
export function serializeState(state) {
  return JSON.stringify(state);
}

/**
 * Load a world from a JSON string (or an already-parsed object).
 * Missing fields are filled with safe defaults so an older or
 * hand-edited save loads instead of crashing; unknown extra fields
 * are kept as-is. Throws a plain Error on malformed JSON.
 *
 * @param {string|Object} data - JSON string or parsed state object.
 * @returns {Object} A world state.
 */
export function loadState(data) {
  const parsed = typeof data === 'string' ? JSON.parse(data) : data;
  if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.plots)) {
    throw new Error('Invalid save data: expected a world state with a plots array.');
  }
  const fresh = createWorld(parsed.seed || 1);
  const merged = { ...fresh, ...parsed };
  // Deep-merge the nested objects so a save missing one key does not
  // wipe the whole sub-object.
  merged.plots = parsed.plots;
  merged.seeds = { ...fresh.seeds, ...(parsed.seeds || {}) };
  merged.harvest = { ...(parsed.harvest || {}) };
  merged.prices = { ...fresh.prices, ...(parsed.prices || {}) };
  merged.quests = Array.isArray(parsed.quests) ? parsed.quests : fresh.quests;
  merged.log = Array.isArray(parsed.log) ? parsed.log : [];
  merged.stats = { ...fresh.stats, ...(parsed.stats || {}) };
  merged.festival = { ...fresh.festival, ...(parsed.festival || {}) };
  merged.today = { ...fresh.today, ...(parsed.today || {}) };
  merged.ribbons = Array.isArray(parsed.ribbons) ? parsed.ribbons : [];
  return merged;
}

/**
 * Deep-clone a world state (JSON-safe clone). Used by screenshot
 * scripts and by the renderer when it needs a scratch copy to
 * simulate a day without touching the live game.
 *
 * @param {Object} state - World state.
 * @returns {Object} An independent deep copy.
 */
export function cloneState(state) {
  return JSON.parse(JSON.stringify(state));
}

// ---------------------------------------------------------------------------
// Convenience getters for the renderer (Builder B) — read-only views
// ---------------------------------------------------------------------------

/**
 * Today's weather as a full Weather object (label, icon, drain, ...),
 * derived from state.weather (the kind string).
 */
export function currentWeather(state) {
  return describeWeather(state.weather || 'sunny', state.day, seasonOf(state.day).name);
}

/**
 * The canvas size this game draws at. Re-exported here so the
 * renderer can import it from the same module as the logic.
 */
export const GAME_CANVAS = { width: CANVAS_WIDTH, height: CANVAS_HEIGHT };
export const GAME_PLOTS = { count: PLOT_COUNT, perBed: PLOTS_PER_BED, beds: BED_COUNT };

// ---------------------------------------------------------------------------
// Plot queries — what needs doing in the garden right now
// ---------------------------------------------------------------------------

/**
 * Plots with a ready crop (growth >= 1). The renderer highlights
 * these with the sparkle badge; the toolbar's basket hint counts them.
 * @param {Object} state - World state.
 * @returns {Object[]} Ready plots.
 */
export function readyPlots(state) {
  return state.plots.filter((p) => p.cropId && p.ready);
}

/**
 * Plots with a planted crop that is thirsty (water < 30) — growth
 * will stall tonight unless watered. The HUD's "thirsty" counter
 * uses this.
 * @param {Object} state - World state.
 * @returns {Object[]} Thirsty planted plots.
 */
export function thirstyPlots(state) {
  return state.plots.filter((p) => p.cropId && p.water < 30);
}

/**
 * Plots with weeds. Weeds block growth until the sickle clears them.
 * @param {Object} state - World state.
 * @returns {Object[]} Weedy plots.
 */
export function weedyPlots(state) {
  return state.plots.filter((p) => p.weed);
}

/**
 * Plots with pests. Pests halt growth until the sickle clears them.
 * @param {Object} state - World state.
 * @returns {Object[]} Plots with pests.
 */
export function pestPlots(state) {
  return state.plots.filter((p) => p.pest);
}

/**
 * Plots that are tilled and empty — plantable right now.
 * @param {Object} state - World state.
 * @returns {Object[]} Tilled empty plots.
 */
export function plantablePlots(state) {
  return state.plots.filter((p) => p.tilled && !p.cropId);
}

/**
 * One-line human-readable description of a plot, for tooltips and
 * for screenshot scripts that print the garden as text. Richer than
 * plotSummary(): it names the growth stage ("Leafy tops") and says
 * what the plot needs next ("needs water", "ready!", "weed!").
 *
 * @param {Object} state - World state.
 * @param {number} plotIdx - Plot index 0..23.
 * @returns {string} e.g. "Plot 7: Ruby Radish — Leafy tops (62%), water 45, needs water".
 */
export function describePlot(state, plotIdx) {
  if (!isValidPlotIdx(state, plotIdx)) return `Plot ${plotIdx}: (invalid)`;
  const p = state.plots[plotIdx];
  if (!p.cropId) {
    if (!p.tilled) return `Plot ${p.id}: untilled soil (water ${p.water}, fertility ${p.fertility})`;
    const needs = [];
    if (p.weed) needs.push('weed — clear with sickle');
    if (p.fertility < 30) needs.push('tired soil — hoe to restore fertility');
    return `Plot ${p.id}: tilled and empty (water ${p.water}, fertility ${p.fertility})${needs.length ? ' — ' + needs.join('; ') : ''}`;
  }
  const crop = getCrop(p.cropId);
  const name = crop ? crop.name : p.cropId;
  const stage = stageName(p.cropId, p.stage);
  const pct = Math.round(p.growth * 100);
  const needs = [];
  if (p.ready) needs.push('READY — harvest with the basket');
  else if (p.weed) needs.push('weed blocks growth — clear with sickle');
  else if (p.pest) needs.push('pests halt growth — clear with sickle');
  else if (p.water < 30) needs.push('needs water');
  else if (p.water < 70) needs.push('growing (water for the bonus)');
  else needs.push('well watered, growing fast');
  if (p.wilted) needs.push('WILTED');
  return `Plot ${p.id}: ${name} — ${stage} (${pct}%), water ${p.water}, fertility ${p.fertility} — ${needs.join('; ')}`;
}

// ---------------------------------------------------------------------------
// Garden report & validation — for the title screen and for debugging
// ---------------------------------------------------------------------------

/**
 * A multi-line plain-text report of the whole garden: day, season,
 * weather, coins, level, pantry, quests, festival progress, and a
 * per-bed plot map. The title screen's "Garden report" panel and
 * screenshot scripts use this; it is also the fastest way to eyeball
 * a save file in a terminal.
 *
 * Plot map legend (one character per plot, 6 per bed):
 *   '.' untilled   '_' tilled empty   'r'/'R' growing crop (R = ready)
 *   'w' weed       '!' pest           '~' wilted
 * A ready crop prints as its crop's first letter in uppercase; a
 * growing crop prints lowercase.
 *
 * @param {Object} state - World state.
 * @returns {string} Multi-line report.
 */
export function gardenReport(state) {
  const season = seasonOf(state.day);
  const weather = currentWeather(state);
  const lines = [];
  lines.push(`Sunnybrook Garden — ${dayLabel(state.day)} (Day ${state.day})`);
  lines.push(`Weather: ${weather.icon} ${weather.label} — ${weather.desc}`);
  lines.push(`Coins: ${state.coins} | XP: ${state.xp} (level ${state.level}) | Score: ${gardenScore(state)}`);
  const planted = state.plots.filter((p) => p.cropId).length;
  const tilled = state.plots.filter((p) => p.tilled).length;
  lines.push(`Plots: ${planted} planted / ${tilled} tilled / ${state.plots.length} total | Ready: ${readyPlots(state).length} | Thirsty: ${thirstyPlots(state).length} | Weeds: ${weedyPlots(state).length} | Pests: ${pestPlots(state).length}`);
  const pantry = Object.entries(state.harvest || {})
    .map(([id, qty]) => `${qty}x ${(getCrop(id) || {}).name || id} @ ${state.prices[id] ?? '?'}c`)
    .join(', ');
  lines.push(`Pantry: ${pantry || '(empty)'}`);
  const seeds = Object.entries(state.seeds || {})
    .filter(([, qty]) => qty > 0)
    .map(([id, qty]) => `${qty}x ${(getCrop(id) || {}).name || id}`)
    .join(', ');
  lines.push(`Seeds: ${seeds || '(none)'}`);
  lines.push(`Festival: earned ${state.festival.earned}/${state.festival.target} coins by end of Summer — ${state.festival.done ? (state.festival.claimed ? 'WON and claimed 🎀' : 'WON — claim the ribbon!') : state.festival.missed ? 'missed this year' : `${daysUntilFestival(state.day)} day(s) left`}`);
  for (const q of state.quests) {
    lines.push(`Quest [${q.claimed ? 'claimed' : q.done ? 'DONE — claim!' : `${q.have}/${q.need}`}] ${q.text} (reward ${q.reward}c)`);
  }
  lines.push('Garden map (.=untilled _=empty r=growing R=ready w=weed !=pest ~=wilted):');
  for (let bed = 0; bed < 8; bed++) {
    let row = `  Bed ${bed + 1}: `;
    for (let col = 0; col < 3; col++) {
      const p = state.plots[bed * 3 + col];
      let ch = '.';
      if (p.cropId) ch = p.ready ? (getCrop(p.cropId).short[0] || 'R').toUpperCase() : (getCrop(p.cropId).short[0] || 'r').toLowerCase();
      else if (p.tilled) ch = '_';
      if (p.weed) ch = 'w';
      else if (p.pest) ch = '!';
      else if (p.wilted && p.cropId) ch = '~';
      row += ch;
    }
    lines.push(row);
  }
  return lines.join('\n');
}

/**
 * Validate a world state and return a list of problems (empty = healthy).
 * Checks the invariants the logic depends on: 24 plots, values in
 * range, known crop ids, prices for every crop, quests well-formed,
 * festival numbers sane. Screenshot scripts run this after a long
 * simulation to prove the state never corrupts; loadState() runs a
 * light version of it by construction (it merges over a fresh world).
 *
 * @param {Object} state - World state.
 * @returns {string[]} Problem descriptions (empty array = valid).
 */
export function validateState(state) {
  const problems = [];
  if (!state || typeof state !== 'object') return ['state is not an object'];
  if (!Number.isInteger(state.day) || state.day < 1) problems.push(`day is ${state.day}`);
  if (!Number.isFinite(state.coins) || state.coins < 0) problems.push(`coins is ${state.coins}`);
  if (!Number.isInteger(state.level) || state.level < 1 || state.level > 50) problems.push(`level is ${state.level}`);
  if (!Array.isArray(state.plots) || state.plots.length !== 24) {
    problems.push(`plots length is ${Array.isArray(state.plots) ? state.plots.length : 'not an array'}`);
    return problems;
  }
  state.plots.forEach((p, i) => {
    if (p.id !== i) problems.push(`plot ${i} has id ${p.id}`);
    if (p.water < 0 || p.water > 100) problems.push(`plot ${i} water ${p.water} out of range`);
    if (p.fertility < 0 || p.fertility > 100) problems.push(`plot ${i} fertility ${p.fertility} out of range`);
    if (p.growth < 0 || p.growth > 1) problems.push(`plot ${i} growth ${p.growth} out of range`);
    if (p.stage < 0 || p.stage > 3) problems.push(`plot ${i} stage ${p.stage} out of range`);
    if (p.cropId && !isCropId(p.cropId)) problems.push(`plot ${i} unknown crop ${p.cropId}`);
    if (p.ready && !p.cropId) problems.push(`plot ${i} ready but empty`);
    if (p.ready && p.growth < 1) problems.push(`plot ${i} ready but growth ${p.growth}`);
  });
  for (const crop of CROPS) {
    if (!Number.isFinite(state.prices[crop.id]) || state.prices[crop.id] < 1) {
      problems.push(`price for ${crop.id} is ${state.prices[crop.id]}`);
    }
  }
  for (const q of state.quests || []) {
    if (q.have > q.need) problems.push(`quest ${q.id} have ${q.have} > need ${q.need}`);
    if (q.done !== (q.have >= q.need)) problems.push(`quest ${q.id} done flag disagrees with progress`);
  }
  if (state.festival.earned < 0) problems.push('festival earned is negative');
  return problems;
}

/**
 * Ribbons the garden has earned so far (from the RIBBONS table in
 * config.js), plus the Festival Ribbon when claimed. The title
 * screen's trophy shelf renders this list.
 *
 * @param {Object} state - World state.
 * @returns {Array<{id: string, name: string, desc: string}>} Earned ribbons.
 */
export function earnedRibbons(state) {
  const out = [];
  for (const ribbon of RIBBONS) {
    try {
      if (ribbon.check(state)) out.push({ id: ribbon.id, name: ribbon.name, desc: ribbon.desc });
    } catch {
      // A ribbon check must never break the game: skip it.
    }
  }
  return out;
}

// Re-export the festival countdown for the HUD.
export { daysUntilFestival } from './seasons.js';

// ---------------------------------------------------------------------------
// Economy report & simulation — balance tooling for screenshots/tests
// ---------------------------------------------------------------------------

/**
 * A live economy report: for every crop, today's market price, the
 * base price, the expected revenue and profit per cycle, and the
 * profit per day — all at TODAY's prices, so the seed-shop "value"
 * hint can show what a crop is actually worth right now instead of
 * at base prices. The report is pure (it reads state, never mutates
 * it) and deterministic per (seed, day).
 *
 * @param {Object} state - World state.
 * @returns {Array<Object>} One row per crop, in seed-shop order:
 *   { id, name, price, base, yield, seedCost, revenue, profit, profitPerDay }
 */
export function economyReport(state) {
  return CROPS.map((crop) => {
    const price = state.prices[crop.id] ?? crop.sell;
    const revenue = crop.yield * price;
    const profit = revenue - crop.seedCost;
    return {
      id: crop.id,
      name: crop.name,
      price,
      base: crop.sell,
      yield: crop.yield,
      seedCost: crop.seedCost,
      revenue,
      profit,
      profitPerDay: Math.round((profit / crop.days) * 100) / 100,
    };
  });
}

/**
 * Simulate N days of hands-off play on a CLONE of the state, using a
 * simple gardener strategy, and return the clone plus a summary.
 * The live state is never touched — this is for screenshot scripts,
 * balance tests and the "what if I just water everything?" question.
 *
 * The strategy, each morning before endDay():
 *   1. Hoe every untilled plot.
 *   2. Plant the best-value in-season crop on every plantable plot
 *      the player can afford (cheapest seed first if coins are short).
 *   3. Water every planted plot with the can.
 *   4. Harvest every ready plot, then sell the whole pantry.
 *   5. Clear weeds and pests with the sickle.
 * It is deliberately naive — a real player beats it by timing the
 * market and resting tired soil — but it proves the economy works:
 * after 28 simulated days the garden should be earning, not broke.
 *
 * @param {Object} state - World state (never mutated).
 * @param {number} days - Days to simulate.
 * @returns {{state: Object, summary: Object}} Clone + summary
 *   { days, coinsStart, coinsEnd, earned, harvested, planted, score }.
 */
export function simulateDays(state, days) {
  const sim = cloneState(state);
  const coinsStart = sim.coins;
  const harvestedStart = sim.stats.harvested;
  const plantedStart = sim.stats.planted;
  const n = Math.max(0, Math.floor(days) || 0);
  for (let d = 0; d < n; d++) {
    const season = seasonOf(sim.day);
    // 1) Hoe everything untilled.
    for (let i = 0; i < sim.plots.length; i++) {
      if (!sim.plots[i].tilled) hoePlot(sim, i);
    }
    // 2) Plant best-value in-season crops where affordable.
    const inSeason = cropsForSeason(season.name)
      .slice()
      .sort((a, b) => (b.yield * b.sell - b.seedCost) / b.days - (a.yield * a.sell - a.seedCost) / a.days);
    for (let i = 0; i < sim.plots.length; i++) {
      const plot = sim.plots[i];
      if (plot.tilled && !plot.cropId) {
        for (const crop of inSeason) {
          if ((sim.seeds[crop.id] || 0) > 0) {
            plantCrop(sim, i, crop.id);
            break;
          }
          if (sim.coins >= crop.seedCost) {
            buySeeds(sim, crop.id, 1);
            plantCrop(sim, i, crop.id);
            break;
          }
        }
      }
    }
    // 3) Water everything planted; 5) clear weeds/pests first so the
    //    sickle does not have to wait a day (order: clear, then water).
    for (let i = 0; i < sim.plots.length; i++) {
      if (sim.plots[i].weed || sim.plots[i].pest) clearPlot(sim, i);
    }
    sim.tool = 'can';
    for (let i = 0; i < sim.plots.length; i++) {
      if (sim.plots[i].cropId) waterPlot(sim, i);
    }
    // 4) Harvest ready, sell all.
    for (let i = 0; i < sim.plots.length; i++) {
      if (sim.plots[i].ready) harvestPlot(sim, i);
    }
    sellAllHarvest(sim);
    endDay(sim);
  }
  return {
    state: sim,
    summary: {
      days: n,
      coinsStart,
      coinsEnd: sim.coins,
      earned: sim.stats.earned - state.stats.earned,
      harvested: sim.stats.harvested - harvestedStart,
      planted: sim.stats.planted - plantedStart,
      score: gardenScore(sim),
    },
  };
}
