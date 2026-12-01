// ============================================================================
// Sunnybrook Garden — crops.js
// ----------------------------------------------------------------------------
// The crop table: all eight crops in the game, plus the pure helpers the
// rest of the code uses to reason about them.
//
// Design notes (for the balance pass, and for Builders B and C):
//
//   * Every crop is a plain data object — no functions, no class instances
//     — so the table survives JSON serialisation, a save/load round trip,
//     and a screenshot script that imports it directly.
//   * `days` is "days to mature" at normal growth: one endDay() with
//     water >= 30 adds growth 1/days (x1.25 if well watered). A 2-day
//     crop is therefore ready after two watered nights; a crop left dry
//     stalls and takes longer. There is no way to buy growth.
//   * `yield` is units of produce per harvest. `sell` is the BASE sell
//     price per unit — the daily market price is
//     round(sell * (0.8 + rng * 0.5)), recomputed at every endDay.
//   * `seedCost` is what one seed packet costs in the seed shop, and
//     also the unit economics the player has to beat: profit per plot
//     per harvest is roughly (yield * sell) - seedCost, before the
//     player re-plants. Radish is the safe tutorial crop; pumpkin is
//     the slow, high-value autumn gamble; sunberry is the long game.
//   * `seasons` lists the seasons a crop grows in. Planting out of
//     season is refused by plantCrop() — the seed shop greys the packet
//     out and the log explains why. Sunberry grows in all four.
//   * `perennial` is true only for Sunberry Bush. A perennial is never
//     removed by harvesting: after a harvest it stays planted at stage 1
//     with growth 0 and fruits again after `regrowDays` watered days.
//     Only the sickle removes it (clearPlot).
//   * `colour` is the crop's canonical colour, used by the renderer for
//     the plant sprite, the seed packet, the harvest icon and the market
//     row. `sproutColour` / `ripeColour` let the renderer tint stages.
//   * `blurb` is the one-line flavour text shown in the seed shop.
//     `tip` is a gameplay hint shown on the crop's detail card.
//
// The eight crops, in the order the seed shop lists them:
//   1. radish    Ruby Radish    2d  spring+summer      yield 2  sell 3   seed 2
//   2. lettuce   Lettuce Leaf   3d  spring+autumn      yield 2  sell 4   seed 3
//   3. carrot    Carrot         3d  spring+summer+aut. yield 2  sell 5   seed 3
//   4. tomato    Sun Tomato     5d  summer             yield 3  sell 8   seed 5
//   5. corn      Golden Corn    6d  summer+autumn      yield 3  sell 10  seed 6
//   6. pumpkin   Moon Pumpkin   8d  autumn             yield 1  sell 18  seed 8
//   7. cabbage   Cabbage        4d  autumn+winter      yield 2  sell 7   seed 4
//   8. sunberry  Sunberry Bush  7d  all seasons        yield 2  sell 12  seed 10 (perennial)
// ============================================================================

import {
  WATER_GROWTH_MIN,
  WATER_BONUS_MIN,
  WATER_BONUS_MULT,
  HEAT_GROWTH_MULT,
  GROWTH_STAGES,
  GROWTH_READY_AT,
  PERENNIAL_REGROW_DAYS,
} from './config.js';

// ---------------------------------------------------------------------------
// The crop table
// ---------------------------------------------------------------------------

/**
 * @typedef {Object} Crop
 * @property {string} id - Stable id used in saves, prices, quests, logs.
 * @property {string} name - Display name ("Ruby Radish").
 * @property {string} short - Short name for tight UI ("Radish").
 * @property {number} days - Days to mature at normal (watered) growth.
 * @property {number} [regrowDays] - Perennials only: days to fruit again.
 * @property {string[]} seasons - Season names the crop grows in.
 * @property {number} yield - Units of produce per harvest.
 * @property {number} sell - Base sell price per unit (coins).
 * @property {number} seedCost - Cost of one seed packet (coins).
 * @property {string} colour - Canonical crop colour (hex).
 * @property {string} sproutColour - Colour of the stage-0 sprout.
 * @property {string} ripeColour - Colour of the ripe (stage-3) plant.
 * @property {string} icon - Emoji icon for the crop (HUD / market rows).
 * @property {string} blurb - One-line flavour text for the seed shop.
 * @property {string} tip - Gameplay hint for the crop detail card.
 * @property {boolean} perennial - True only for Sunberry Bush.
 */

/** The eight crops of Sunnybrook Garden, in seed-shop order. */
export const CROPS = [
  {
    id: 'radish',
    name: 'Ruby Radish',
    short: 'Radish',
    days: 2,
    seasons: ['Spring', 'Summer'],
    yield: 2,
    sell: 3,
    seedCost: 2,
    colour: '#e5484d',
    sproutColour: '#7ec850',
    ripeColour: '#e5484d',
    icon: '🔴',
    blurb: 'Fast and fiery. Ready in just 2 days — the perfect first crop.',
    tip: 'Plant radishes on day 1: they pay for themselves before Spring ends.',
    perennial: false,
  },
  {
    id: 'lettuce',
    name: 'Lettuce Leaf',
    short: 'Lettuce',
    days: 3,
    seasons: ['Spring', 'Autumn'],
    yield: 2,
    sell: 4,
    seedCost: 3,
    colour: '#8fce62',
    sproutColour: '#a8d97a',
    ripeColour: '#5da83a',
    icon: '🥬',
    blurb: 'Crisp, cool-weather leaves. Loves Spring mornings and Autumn air.',
    tip: 'Lettuce wilts fast in Summer heat — it will not even plant there.',
    perennial: false,
  },
  {
    id: 'carrot',
    name: 'Carrot',
    short: 'Carrot',
    days: 3,
    seasons: ['Spring', 'Summer', 'Autumn'],
    yield: 2,
    sell: 5,
    seedCost: 3,
    colour: '#f08c21',
    sproutColour: '#7ec850',
    ripeColour: '#f08c21',
    icon: '🥕',
    blurb: 'The reliable all-rounder. Grows in three seasons, sells steady.',
    tip: 'Carrots grow almost anywhere — keep a few plots on them all year.',
    perennial: false,
  },
  {
    id: 'tomato',
    name: 'Sun Tomato',
    short: 'Tomato',
    days: 5,
    seasons: ['Summer'],
    yield: 3,
    sell: 8,
    seedCost: 5,
    colour: '#e63b2e',
    sproutColour: '#7ec850',
    ripeColour: '#e63b2e',
    icon: '🍅',
    blurb: 'Summer in a fruit. Five days of sun for three fat tomatoes.',
    tip: 'Tomatoes only grow in Summer — sow them the day Summer starts.',
    perennial: false,
  },
  {
    id: 'corn',
    name: 'Golden Corn',
    short: 'Corn',
    days: 6,
    seasons: ['Summer', 'Autumn'],
    yield: 3,
    sell: 10,
    seedCost: 6,
    colour: '#f2c230',
    sproutColour: '#7ec850',
    ripeColour: '#f2c230',
    icon: '🌽',
    blurb: 'Tall golden stalks. Six days of patience, three ears of gold.',
    tip: 'Corn pays best when the market spikes — watch the daily price.',
    perennial: false,
  },
  {
    id: 'pumpkin',
    name: 'Moon Pumpkin',
    short: 'Pumpkin',
    days: 8,
    seasons: ['Autumn'],
    yield: 1,
    sell: 18,
    seedCost: 8,
    colour: '#e07b39',
    sproutColour: '#7ec850',
    ripeColour: '#e07b39',
    icon: '🎃',
    blurb: 'One enormous moon-orange pumpkin. Eight days. Worth the wait.',
    tip: 'The single most valuable harvest in the game — but one bad dry spell costs a week.',
    perennial: false,
  },
  {
    id: 'cabbage',
    name: 'Cabbage',
    short: 'Cabbage',
    days: 4,
    seasons: ['Autumn', 'Winter'],
    yield: 2,
    sell: 7,
    seedCost: 4,
    colour: '#9ed67a',
    sproutColour: '#a8d97a',
    ripeColour: '#7cb85a',
    icon: '🥦',
    blurb: 'A hardy winter head. Keeps growing when the garden goes quiet.',
    tip: 'Cabbage is the only crop that fruits in Winter — plant it in late Autumn.',
    perennial: false,
  },
  {
    id: 'sunberry',
    name: 'Sunberry Bush',
    short: 'Sunberry',
    days: 7,
    regrowDays: 3,
    seasons: ['Spring', 'Summer', 'Autumn', 'Winter'],
    yield: 2,
    sell: 12,
    seedCost: 10,
    colour: '#7a4fd0',
    sproutColour: '#7ec850',
    ripeColour: '#9b6ee8',
    icon: '🫐',
    blurb: 'A perennial berry bush. Fruits in 7 days, then again every 3 days, forever.',
    tip: 'The most expensive seed — but it never needs replanting. A bush planted in Spring pays all year.',
    perennial: true,
  },
];

/** The crop ids, in seed-shop order. */
export const CROP_IDS = CROPS.map((c) => c.id);

/** Number of crops in the game (8). */
export const CROP_COUNT = CROPS.length;

// ---------------------------------------------------------------------------
// Lookups
// ---------------------------------------------------------------------------

/**
 * Get a crop definition by id.
 * @param {string} id - Crop id, e.g. 'radish'.
 * @returns {Crop|undefined} The crop, or undefined for an unknown id.
 */
export function getCrop(id) {
  return CROPS.find((c) => c.id === id);
}

/**
 * True if `id` is a known crop id.
 * @param {string} id - Candidate crop id.
 * @returns {boolean}
 */
export function isCropId(id) {
  return CROPS.some((c) => c.id === id);
}

/**
 * All crops that grow in a given season.
 * @param {string} seasonName - e.g. 'Summer'.
 * @returns {Crop[]} Crops whose `seasons` include the season, in shop order.
 */
export function cropsForSeason(seasonName) {
  return CROPS.filter((c) => c.seasons.includes(seasonName));
}

/**
 * Crop ids that grow in a given season.
 * @param {string} seasonName - e.g. 'Summer'.
 * @returns {string[]} Ids in shop order.
 */
export function cropIdsForSeason(seasonName) {
  return cropsForSeason(seasonName).map((c) => c.id);
}

/**
 * True if a crop can be planted in a given season.
 * @param {string} cropId - Crop id.
 * @param {string} seasonName - Season name.
 * @returns {boolean}
 */
export function growsInSeason(cropId, seasonName) {
  const crop = getCrop(cropId);
  return !!crop && crop.seasons.includes(seasonName);
}

/**
 * True if the crop is a perennial (never removed by harvesting).
 * @param {string} cropId - Crop id.
 * @returns {boolean}
 */
export function isPerennial(cropId) {
  const crop = getCrop(cropId);
  return !!crop && crop.perennial === true;
}

// ---------------------------------------------------------------------------
// Growth math — the single place the growth formula lives
// ---------------------------------------------------------------------------

/**
 * Days a planted crop takes to mature from its current state.
 * For a normal crop this is just `crop.days`. For a perennial that has
 * already fruited once (plot.regrown === true) it is `crop.regrowDays`
 * (3 for Sunberry), because only the first fruiting takes the full 7 days.
 *
 * @param {Crop} crop - Crop definition.
 * @param {Object} [plot] - The plot the crop is growing in (optional).
 *   If the plot has `regrown === true` and the crop is perennial, the
 *   regrow cycle length is used.
 * @returns {number} Days to mature from growth 0.
 */
export function daysToMature(crop, plot) {
  if (!crop) return 1;
  if (crop.perennial && plot && plot.regrown) {
    return crop.regrowDays || PERENNIAL_REGROW_DAYS;
  }
  return crop.days;
}

/**
 * How much growth (0..1 scale) a crop gains in one endDay.
 *
 * Rules, in order:
 *   1. No crop, weed, or pest on the plot -> 0 (the caller checks these
 *      first; this function also returns 0 for safety).
 *   2. Water below WATER_GROWTH_MIN (30) -> 0. The plant is thirsty
 *      and stalls. This is the only hard gate: everything else is a
 *      multiplier on top of the base rate.
 *   3. Base rate is 1 / daysToMature: a 2-day crop gains 0.5/night.
 *   4. Well watered (water >= 70) -> x1.25 (WATER_BONUS_MULT).
 *   5. Heat wave, watered -> x1.1 (HEAT_GROWTH_MULT). Heat is a
 *      risk/reward day: the drain is brutal, but a watered crop grows
 *      a little faster.
 *
 * @param {Crop} crop - Crop definition.
 * @param {Object} plot - Plot state: { water, weed, pest, regrown }.
 * @param {string} weatherKind - 'sunny' | 'cloudy' | 'rain' | 'heat'.
 * @returns {number} Growth gained this night (0 if stalled).
 */
export function growthPerDay(crop, plot, weatherKind) {
  if (!crop || !plot) return 0;
  if (plot.weed || plot.pest) return 0;
  if (plot.water < WATER_GROWTH_MIN) return 0;
  let gain = 1 / daysToMature(crop, plot);
  if (plot.water >= WATER_BONUS_MIN) gain *= WATER_BONUS_MULT;
  if (weatherKind === 'heat') gain *= HEAT_GROWTH_MULT;
  return gain;
}

/**
 * Visible growth stage (0..3) for a growth value in [0, 1].
 * stage = floor(growth * 4), clamped to 0..3. A crop at growth 0.75
 * already shows stage 3 (ripe-looking) but is not harvestable until
 * growth >= 1 — the renderer draws the "ready" sparkle only then.
 *
 * @param {number} growth - Growth in [0, 1].
 * @returns {number} Stage 0, 1, 2 or 3.
 */
export function stageForGrowth(growth) {
  const stage = Math.floor(growth * GROWTH_STAGES);
  if (stage < 0) return 0;
  if (stage > GROWTH_STAGES - 1) return GROWTH_STAGES - 1;
  return stage;
}

/**
 * True if a growth value means the crop is ready to harvest.
 * @param {number} growth - Growth in [0, 1].
 * @returns {boolean}
 */
export function isReady(growth) {
  return growth >= GROWTH_READY_AT;
}

// ---------------------------------------------------------------------------
// Economy helpers — per-crop money math
// ---------------------------------------------------------------------------

/**
 * Cost of one seed packet.
 * @param {string} cropId - Crop id.
 * @returns {number} Seed cost in coins (0 for unknown crops).
 */
export function seedCost(cropId) {
  const crop = getCrop(cropId);
  return crop ? crop.seedCost : 0;
}

/**
 * Base sell price of one unit of produce.
 * @param {string} cropId - Crop id.
 * @returns {number} Base sell price in coins (0 for unknown crops).
 */
export function baseSellPrice(cropId) {
  const crop = getCrop(cropId);
  return crop ? crop.sell : 0;
}

/**
 * Expected gross revenue of one harvest (yield x base sell), before the
 * daily market fluctuation and before the low-fertility penalty.
 * @param {string} cropId - Crop id.
 * @returns {number} Coins.
 */
export function harvestValue(cropId) {
  const crop = getCrop(cropId);
  return crop ? crop.yield * crop.sell : 0;
}

/**
 * Expected net profit of one plant -> harvest cycle: revenue minus the
 * seed packet. Positive means the crop pays for itself; the bigger the
 * number, the better the return on the seed investment. Used by the
 * seed-shop "value" hint and by quest generation (quests favour crops
 * the player can actually afford to grow).
 *
 * @param {string} cropId - Crop id.
 * @returns {number} Coins of expected profit per cycle.
 */
export function profitPerCycle(cropId) {
  const crop = getCrop(cropId);
  return crop ? crop.yield * crop.sell - crop.seedCost : 0;
}

/**
 * Profit per day of growing time — profit divided by days to mature.
 * This is the fair way to compare a 2-day radish with an 8-day
 * pumpkin: radish earns ~2 coins/day, pumpkin ~1.25, sunberry's
 * regrow cycle earns ~4.6 coins/day once established. The seed shop
 * sorts by this when it shows "best value" hints.
 *
 * @param {string} cropId - Crop id.
 * @returns {number} Coins of expected profit per growing day.
 */
export function profitPerDay(cropId) {
  const crop = getCrop(cropId);
  if (!crop) return 0;
  return profitPerCycle(cropId) / crop.days;
}

/**
 * Total value of a harvest inventory at given per-crop prices.
 * @param {Object} harvest - Map cropId -> units held.
 * @param {Object} prices - Map cropId -> price per unit.
 * @returns {number} Total coins the inventory would sell for.
 */
export function harvestInventoryValue(harvest, prices) {
  let total = 0;
  for (const cropId of Object.keys(harvest || {})) {
    const qty = harvest[cropId] || 0;
    const price = (prices && prices[cropId]) || 0;
    total += qty * price;
  }
  return total;
}

// ---------------------------------------------------------------------------
// Growth stage names — what each stage looks like, per crop
// ---------------------------------------------------------------------------
/**
 * Human-readable names for the four growth stages, per crop. The
 * renderer uses these for the crop detail card ("Stage 2: Leafy
 * shoots") and for the plot tooltip; the log uses them when a crop
 * changes stage. Stage 3 is always the ripe stage, but its name
 * differs — a tomato "ripens", a pumpkin "swells", a bush "berries".
 */
export const STAGE_NAMES = {
  radish: ['Seed in soil', 'Green shoots', 'Leafy tops', 'Ruby bulbs showing'],
  lettuce: ['Seed in soil', 'Tiny leaves', 'Leafy head forming', 'Crisp full head'],
  carrot: ['Seed in soil', 'Feathery tops', 'Orange shoulders showing', 'Ready to pull'],
  tomato: ['Seed in soil', 'Seedling vine', 'Yellow flowers', 'Red fruit ripening'],
  corn: ['Seed in soil', 'Green shoots', 'Tall stalks', 'Golden ears'],
  pumpkin: ['Seed in soil', 'Broad leaves', 'Vine spreading', 'Moon-orange and huge'],
  cabbage: ['Seed in soil', 'Small leaves', 'Head forming', 'Firm round head'],
  sunberry: ['Seed in soil', 'Small bush', 'Flowering bush', 'Berries ripe'],
};

/**
 * Stage name for a crop at a given stage (0..3).
 * @param {string} cropId - Crop id.
 * @param {number} stage - Stage 0..3.
 * @returns {string} e.g. 'Leafy tops'.
 */
export function stageName(cropId, stage) {
  const names = STAGE_NAMES[cropId];
  if (!names) return `Stage ${stage}`;
  const s = Math.max(0, Math.min(3, Math.floor(stage) || 0));
  return names[s];
}

// ---------------------------------------------------------------------------
// Crop guide — the numbers a player actually decides on
// ---------------------------------------------------------------------------
/**
 * One guide row per crop: the economics in plain language, for the
 * seed-shop detail card. `cycleProfit` is (yield x sell) - seedCost
 * at base prices; `dailyProfit` divides by days to mature; `verdict`
 * is the one-line recommendation. Perennials are special-cased: the
 * first cycle takes 7 days, but every regrow cycle takes 3 and costs
 * no new seed, so the bush's daily profit after establishment is
 * (2 x 12) / 3 = 8 coins/day — the best in the game, which is why the
 * seed costs 10 coins up front.
 */
export function cropGuide(cropId) {
  const crop = getCrop(cropId);
  if (!crop) return null;
  const cycleProfit = profitPerCycle(cropId);
  const dailyProfit = profitPerDay(cropId);
  let verdict;
  if (crop.perennial) {
    verdict = 'Best long-term investment: expensive seed, free harvests forever after.';
  } else if (dailyProfit >= 2) {
    verdict = 'Fast money — plant often, sell often.';
  } else if (crop.sell >= 15) {
    verdict = 'Slow but valuable — plant early in its season and protect it.';
  } else {
    verdict = 'Steady earner — a reliable filler for spare plots.';
  }
  return {
    id: crop.id,
    name: crop.name,
    days: crop.days,
    regrowDays: crop.regrowDays || null,
    seasons: crop.seasons.slice(),
    yield: crop.yield,
    sell: crop.sell,
    seedCost: crop.seedCost,
    cycleProfit,
    dailyProfit: Math.round(dailyProfit * 100) / 100,
    regrowDailyProfit: crop.perennial ? Math.round(((crop.yield * crop.sell) / (crop.regrowDays || 3)) * 100) / 100 : null,
    colour: crop.colour,
    icon: crop.icon,
    blurb: crop.blurb,
    tip: crop.tip,
    perennial: crop.perennial,
    verdict,
  };
}

/** Guide rows for all eight crops, in seed-shop order. */
export function allCropGuides() {
  return CROPS.map((c) => cropGuide(c.id));
}

/**
 * The best-value crop to plant right now, by profit per day, among
 * the crops that grow in the given season. The seed shop's "Best
 * value" hint uses this; it is a suggestion, not a rule — a player
 * chasing a quest or the festival may still prefer something else.
 *
 * @param {string} seasonName - e.g. 'Summer'.
 * @returns {Crop|null} The highest profit-per-day crop for the season.
 */
export function bestValueCropForSeason(seasonName) {
  const inSeason = cropsForSeason(seasonName);
  if (inSeason.length === 0) return null;
  let best = inSeason[0];
  for (const crop of inSeason) {
    if (profitPerDay(crop.id) > profitPerDay(best.id)) best = crop;
  }
  return best;
}

/**
 * Companion notes: which crops sit well together in a rotation.
 * This is flavour + a real mechanical hint: the game has no
 * companion bonuses, but rotating crops (not planting the same crop
 * in the same plot twice running) keeps fertility healthier, because
 * different crops are harvested on different days and the plot gets
 * hoed in between. The guide states that plainly instead of
 * inventing a hidden mechanic.
 */
export const ROTATION_NOTES = [
  'Do not plant the same crop in the same plot twice in a row: harvest, hoe the empty plot (+15 fertility), then plant something else.',
  'Radish -> carrot -> lettuce is the classic Spring rotation: fast, medium, then cool-weather, and the plot is rested between each.',
  'Pumpkins are heavy feeders: always hoe the plot twice after a pumpkin harvest before planting again.',
  'A Sunberry Bush never leaves its plot, so give it a plot you will not need for rotations — a corner plot is ideal.',
  'Cabbage after corn works well: corn comes out in Autumn, cabbage goes in and keeps growing into Winter.',
];

// ---------------------------------------------------------------------------
// Field notes — the gardener's notebook, per crop
// ---------------------------------------------------------------------------
/**
 * Field notes: a few sentences of flavour plus the hard mechanics,
 * per crop. The seed-shop detail card shows the field note when the
 * player inspects a crop; the help screen's "Crops" page lists them
 * all. They are data, not code, but they are written from the same
 * numbers as the table above — if the numbers change, the notes must
 * change with them (that is why each note quotes the numbers).
 */
export const FIELD_NOTES = {
  radish: `Ruby Radish — the garden's sprint crop. Two days from seed to table, and the cheapest packet in the shop at 2 coins. A harvest is 2 bulbs at 3 coins each, so one cycle returns 6 coins on a 2-coin seed: the fastest money in Sunnybrook, and the crop the tutorial teaches with. It grows in Spring and Summer only; plant it in the gaps between slower crops, and always keep one bed turning radishes over while the big crops mature. Watch the water: a dry radish stalls just like anything else, and two lost days are a whole lost cycle.`,
  lettuce: `Lettuce Leaf — the cool-weather classic. Three days to a crisp head, 2 leaves per harvest at 4 coins each, seed 3 coins. It grows in Spring and Autumn and refuses Summer outright: the shop will not even sell you the idea in July. Lettuce is the crop that teaches seasons — plant it on Spring 1 and again the day Autumn starts, and let it rest in between. It wilts fast if neglected, but it is forgiving about fertility: even tired soil still gives a full head most of the time.`,
  carrot: `Carrot — the reliable all-rounder, and the crop most gardens are built on. Three days, 2 carrots at 5 coins each, seed 3 coins, and it grows in Spring, Summer and Autumn: three seasons out of four. There is no trick to carrots, and that is the trick — a bed of carrots is money you can count on while the pumpkins gamble and the tomatoes wait for Summer. Pull them the day they are ready; a ripe carrot left in the ground is a plot that could be growing the next one.`,
  tomato: `Sun Tomato — Summer in a fruit, and Summer only. Five days of sun for 3 tomatoes at 8 coins each, seed 5 coins. Tomatoes are the first crop that makes the player plan: sow them the day Summer starts (day 15), water them through the heat waves, and they pay 24 coins a plot against a 5-coin seed. Sow them late and the season ends first. They love the heat bonus — a watered tomato in a heat wave grows 10% faster — but they drink hard: 40 water a day in a heat wave means watering every single day.`,
  corn: `Golden Corn — the tall golden gamble. Six days, 3 ears at 10 coins each, seed 6 coins: 30 coins a plot at base prices, the best per-day return in Summer alongside the tomato, and it keeps growing into Autumn. Corn is the crop to plant when the market price spikes — check the price board before you sell, because a 130% day turns a corn harvest into 39 coins. Its weakness is time: six days is three radish cycles, so a dry spell that stalls corn costs more than a dry spell that stalls anything else.`,
  pumpkin: `Moon Pumpkin — one enormous moon-orange fruit, eight days, 18 coins base, seed 8 coins. The single most valuable harvest in the game, and the slowest. A pumpkin planted on Autumn 1 ripens on Autumn 9; planted on Autumn 7 it never ripens at all, and the seed is lost. Pumpkins are heavy feeders: a harvest drops the plot to 72 fertility, and a second pumpkin in the same plot without hoeing first will come up short. Plant one per Autumn, guard it, and sell it on a high-price day — a 130% pumpkin is worth 23 coins.`,
  cabbage: `Cabbage — the hardy winter head. Four days, 2 heads at 7 coins each, seed 4 coins, and the only crop that fruits in Winter. Plant it in late Autumn and it keeps growing while the rest of the garden sleeps; plant it in Winter and it still comes up. Cabbage is the crop that makes Winter a season instead of a pause: a Winter garden is a cabbage garden with a sunberry bush in the corner. It is also the most forgiving crop in the game about water — it still grows on cloudy Winter days when everything else would sulk.`,
  sunberry: `Sunberry Bush — the perennial, and the best investment in Sunnybrook. The seed costs 10 coins, the most in the shop, and the first fruiting takes 7 days. But the bush is never removed by harvesting: it fruits 2 berries at 12 coins each, then fruits again every 3 days, forever, in every season, with no new seed to buy. After establishment that is 8 coins a day from a single plot — more than any annual. Plant it early, give it a corner plot you will not need for rotations, water it like anything else, and it will pay for the whole garden by mid-Summer. The only way to remove a bush is the sickle.`,
};

/**
 * Field note for a crop (flavour + mechanics, for the detail card).
 * @param {string} cropId - Crop id.
 * @returns {string} The field note, or '' for an unknown crop.
 */
export function fieldNote(cropId) {
  return FIELD_NOTES[cropId] || '';
}
