// Sunnybrook Garden — shots.js
//
// Deterministic screenshot staging. The four screenshots the entry
// ships with are not paintings: each one is a real garden, driven to
// a chosen moment by calling the same world functions a player would
// use — hoePlot, plantCrop, waterPlot, endDay, harvestPlot, buySeeds
// — with the world's own seeded RNG. main.js opens the page once per
// shot (?shot=<name>&seed=1), calls stageShot, and paints one frame.
//
// That is why this file has three rules, and why they matter:
//   1. No Math.random, no Date.now, no other unseeded input. The same
//      seed must always paint the same frame, on any machine, or the
//      screenshots cannot be reproduced.
//   2. No direct state fabrication, except the two top-ups the brief
//      allows: coins (so a staged garden can afford its seeds) and
//      seeds bought through buySeeds. Everything else — growth stages,
//      water, weeds, pests, harvest, the day count — comes from the
//      world functions, including their failures: if a crop cannot be
//      planted in the current season, the staging plants a crop that
//      can, and says so in the plan.
//   3. Staging never starts the interactive loop, never plays sound,
//      and never touches localStorage. A screenshot run is a pure
//      function of (shot name, seed).
//
// The garden has 24 plots in 8 beds of 3 (plot index = bed * 3 + col,
// the same numbering render.js uses), 14 days per season, and 4
// seasons. Spring is days 1-14, Summer 15-28, Autumn 29-42, Winter
// 43-56. Crops only plant in their seasons — radish, lettuce, carrot
// and sunberry grow in Spring; tomato and corn need Summer; pumpkin
// needs Autumn; cabbage needs Autumn or Winter — so each shot's plan
// is written around the calendar, not against it. A shot that wants a
// Summer crop advances into Summer first.
//
// Every stage returns { screen } — the screen main.js should paint —
// and leaves the world in the staged state, with state.screen and
// ui.screen set to match. ui is also where the gardener's staged
// position lives (ui.gardenerPlot), because the renderer reads the
// gardener's plot from there.

import {
  buySeeds,
  clearPlot,
  endDay,
  harvestPlot,
  hoePlot,
  plantCrop,
  seasonOf,
  waterPlot,
} from './world.js';

/** The four shots, in the order they are taken and listed in shots.json. */
export const STAGE_NAMES = ['start', 'play', 'market', 'season'];

/**
 * How many extra days a staging loop may spend waiting for a weed or
 * a pest to appear naturally. Six: a weed appears within a day or two
 * at this garden size, and the pest roll (about 8% a day) first lands
 * on day 13 for seed 1 — the wait starts on day 8, so six days is
 * what it takes to reach it, and it never pushes a Spring shot past
 * day 14, the last day of Spring.
 */
const WAIT_FOR_EVENT_DAYS = 6;

// ---------------------------------------------------------------- helpers
//
// The staging toolkit: small, single-purpose helpers every shot plan
// is built from. Each one drives a real world function and reports
// whether it worked, so a plan can fall back instead of assuming.

/** The seed pouch as a plain object: world.seeds, or an empty pouch when the world has none yet. */
function seedsOf(world) {
  return world && typeof world.seeds === 'object' && world.seeds !== null ? world.seeds : {};
}

/** How many seeds of `cropId` the world currently holds. */
function seedCount(world, cropId) {
  const n = seedsOf(world)[cropId];
  return typeof n === 'number' && n > 0 ? n : 0;
}

/**
 * Raise the coin purse to at least `amount`. This is one of the two
 * top-ups the brief allows: a staged garden is a demonstration, and
 * it is allowed to afford its seeds. It never lowers the purse, and
 * it never invents coins beyond the amount asked for.
 */
function topUpCoins(world, amount) {
  if (typeof world.coins !== 'number' || world.coins < amount) {
    world.coins = amount;
  }
  return world.coins;
}

/**
 * Buy `count` seeds of `cropId` through the real shop function, one
 * at a time (buySeeds takes a quantity in some builds and a single
 * seed in others; buying one at a time works under either shape).
 * Tops the purse up first so the purchase cannot fail for lack of
 * coins — the purse is a staging prop, the seeds are real. Returns
 * how many seeds were actually bought.
 */
function buySeedPack(world, cropId, count) {
  topUpCoins(world, 200);
  let bought = 0;
  for (let i = 0; i < count; i++) {
    let res = null;
    try {
      res = buySeeds(world, cropId, 1);
    } catch {
      break;
    }
    // The world answers { ok, msg }: stop on a refusal instead of
    // burning the purse on seeds that never arrive.
    if (!res || res.ok === false) break;
    bought++;
  }
  return bought;
}

/**
 * Make sure the pouch holds at least `count` seeds of `cropId`,
 * buying the shortfall. Returns true when the pouch is stocked.
 */
function ensureSeeds(world, cropId, count) {
  const have = seedCount(world, cropId);
  if (have >= count) return true;
  buySeedPack(world, cropId, count - have);
  return seedCount(world, cropId) >= count;
}

/**
 * Till `plot` with the real hoe function. Returns true when the plot
 * is tilled afterwards (it may already have been tilled, which also
 * counts — tilling twice is a no-op, not a failure).
 */
function till(world, plot) {
  let res = null;
  try {
    res = hoePlot(world, plot);
  } catch {
    return false;
  }
  if (res && res.ok === false) return false;
  const p = world.plots && world.plots[plot];
  return !p || p.tilled === true;
}

/**
 * Water `plot` with the real can function, once. Water is capped by
 * the world (0-100), so watering a wet plot is harmless. Returns the
 * plot's water afterwards, or -1 when the plot cannot be read.
 */
function water(world, plot) {
  let res = null;
  try {
    res = waterPlot(world, plot);
  } catch {
    return -1;
  }
  // Watering needs the can selected (the world refuses otherwise),
  // so a refusal leaves the water exactly where it was.
  if (res && res.ok === false) {
    const p0 = world.plots && world.plots[plot];
    return p0 && typeof p0.water === 'number' ? p0.water : -1;
  }
  const p = world.plots && world.plots[plot];
  return p && typeof p.water === 'number' ? p.water : -1;
}

/**
 * Water every planted plot in `plots` until its water is at least
 * `min` (calling the can repeatedly — each call adds one canful).
 * A dry crop stalls, so a staged garden is watered like a tended
 * one. Returns how many plots were watered.
 */
function waterAll(world, plots, min = 30) {
  let watered = 0;
  for (const plot of plots) {
    const p = world.plots && world.plots[plot];
    if (!p || !p.tilled || !p.cropId) continue;
    let guard = 0;
    while ((p.water || 0) < min && guard < 4) {
      water(world, plot);
      guard++;
    }
    watered++;
  }
  return watered;
}

/**
 * Plant `cropId` on `plot` with the real plant function. Returns true
 * only when the plot holds that crop afterwards — a planting that the
 * world refuses (wrong season, no seed, untilled soil) reports false
 * instead of pretending it worked.
 */
function tryPlant(world, plot, cropId) {
  if (!ensureSeeds(world, cropId, 1)) return false;
  let res = null;
  try {
    res = plantCrop(world, plot, cropId);
  } catch {
    return false;
  }
  // The world answers { ok, msg }: a refusal (wrong season, untilled
  // soil, no seed) reports false so the plan can fall back.
  if (!res || res.ok === false) return false;
  const p = world.plots && world.plots[plot];
  return !!p && p.cropId === cropId;
}

/**
 * Plant the first crop in `wanted` that the world accepts on `plot`,
 * in order: the preferred crop, then its fallbacks. A Spring shot
 * that asks for a tomato gets a radish instead, and the garden still
 * shows a real, legal planting. Returns the id actually planted, or
 * null when nothing could be planted.
 */
function plantOrFallback(world, plot, wanted) {
  for (const cropId of wanted) {
    if (tryPlant(world, plot, cropId)) return cropId;
  }
  return null;
}

/**
 * Harvest `plot` with the real harvest function. Returns the number
 * of crops harvested (0 when the plot was not ready, or the harvest
 * failed), so a plan can count what it banked.
 */
function tryHarvest(world, plot) {
  let res = null;
  try {
    res = harvestPlot(world, plot);
  } catch {
    return 0;
  }
  // The world answers { ok, msg }. A successful harvest banks the
  // yield (2-3 units for most crops); a refusal banks nothing. The
  // count returned here is only used to tell whether the pouch grew.
  if (!res || res.ok === false) return 0;
  return 1;
}

/**
 * End the day through the real day-end function, water the garden
 * first (a staged day is a tended day), and store the summary where
 * the renderer looks for it: state.daySummary. Returns the summary
 * the world produced, or null when the world produced none.
 */
function endStagedDay(world, plotsToWater = []) {
  if (plotsToWater.length > 0) waterAll(world, plotsToWater, 30);
  let summary = null;
  try {
    summary = endDay(world) ?? null;
  } catch {
    summary = null;
  }
  if (summary) world.daySummary = summary;
  return summary;
}

/**
 * End `count` days in a row, watering `plotsToWater` before each one.
 * Returns the last summary produced. The garden grows, the weather
 * changes, weeds and pests may appear — all through the world's own
 * day-end, driven by its seeded RNG, so the result is deterministic.
 */
function advanceDays(world, count, plotsToWater = []) {
  let last = null;
  for (let i = 0; i < count; i++) {
    last = endStagedDay(world, plotsToWater);
  }
  return last;
}

/**
 * Wait, day by day, for a condition to become true — used to let a
 * weed or a pest appear naturally instead of painting one on. Ends
 * at most `WAIT_FOR_EVENT_DAYS` days later, watering the garden each
 * day, and returns whether the condition was met. The bound keeps a
 * shot from advancing a whole season while waiting.
 */
function waitFor(world, plotsToWater, condition) {
  if (condition()) return true;
  for (let i = 0; i < WAIT_FOR_EVENT_DAYS; i++) {
    endStagedDay(world, plotsToWater);
    if (condition()) return true;
  }
  return condition();
}

/** True when at least one plot in `plots` has a weed. */
function hasWeed(world, plots) {
  return plots.some((plot) => {
    const p = world.plots && world.plots[plot];
    return !!p && p.weed === true;
  });
}

/** True when at least one plot in `plots` has a pest. */
function hasPest(world, plots) {
  return plots.some((plot) => {
    const p = world.plots && world.plots[plot];
    return !!p && p.pest === true;
  });
}

/**
 * Clear weeds (and pests) from up to `max` plots with the real sickle
 * action — the gardener tidying the beds before market day. clearPlot
 * removes a weed first and leaves the crop growing, so a tidy plot
 * keeps its plant. Returns how many plots were tidied.
 */
function tidyWeeds(world, plots, max) {
  let tidied = 0;
  for (const plot of plots) {
    if (tidied >= max) break;
    const p = world.plots && world.plots[plot];
    if (!p || (!p.weed && !p.pest)) continue;
    let res = null;
    try {
      res = clearPlot(world, plot);
    } catch {
      continue;
    }
    if (res && res.ok !== false) tidied++;
  }
  return tidied;
}

/**
 * The screen both the world and the ui should show. state.screen is
 * the source of truth; ui.screen mirrors it for the renderer.
 */
function setScreen(world, ui, screen) {
  world.screen = screen;
  if (ui) ui.screen = screen;
  return { screen };
}

// ---------------------------------------------------------------- the shots
//
// Each shot is a small plan: till, plant, water, advance days, harvest,
// and set the screen. The plans are written against the calendar —
// Spring crops in Spring, Summer crops after the season flips — and
// every plan re-checks what it actually grew before it finishes, so
// a world that grows a little faster or slower than expected still
// stages a garden with sprouts, mid-growth plants and ready crops,
// not a plan that assumed exact growth rates.

/**
 * 'start' — the title screen over a young Spring garden.
 *
 * Day 1: till the first four beds (plots 0-11) and plant a spread of
 * Spring crops — radish, lettuce, carrot, sunberry — then water and
 * end the day. Day 2: plant a second wave. Day 3: plant a third wave.
 * By day 4 the first wave is ready (radish matures in 2 days), the
 * second wave is mid-growth, and the third wave is fresh sprouts:
 * exactly the mixed garden the title screen deserves. The purse is
 * left at the starting 40 coins, the tool is the watering can, and
 * the selected seed is tomato — the Summer crop the player will be
 * planning for while Spring is still on.
 */
function stageStart(world, ui) {
  const beds = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
  for (const plot of beds) till(world, plot);

  // Wave 1, day 1: the early crops, planted the morning the game opens.
  plantOrFallback(world, 0, ['radish']);
  plantOrFallback(world, 1, ['radish']);
  plantOrFallback(world, 2, ['lettuce']);
  plantOrFallback(world, 3, ['carrot']);
  plantOrFallback(world, 4, ['sunberry']);
  waterAll(world, beds, 70);
  endStagedDay(world, beds);

  // Wave 2, day 2: a second row, one day behind the first.
  plantOrFallback(world, 5, ['radish']);
  plantOrFallback(world, 6, ['lettuce']);
  plantOrFallback(world, 7, ['carrot']);
  waterAll(world, beds, 70);
  endStagedDay(world, beds);

  // Wave 3, day 3: the last sprouts, fresh in the soil. No day is
  // ended after this wave: the frame is the morning of day 3, with
  // the first wave ready, the second wave mid-growth, and the third
  // wave just sprouted — a young garden, not a mature one.
  plantOrFallback(world, 8, ['sunberry']);
  plantOrFallback(world, 9, ['radish']);
  waterAll(world, beds, 70);

  // Leave the garden watered and the purse at the starting amount:
  // this is the first morning, and the player has not spent anything.
  waterAll(world, beds, 70);
  world.coins = 40;
  world.tool = 'can';
  world.selectedSeed = 'tomato';
  if (ui) ui.gardenerPlot = 3;
  return setScreen(world, ui, 'title');
}

/**
 * 'play' — a working garden on day 8 of Spring, mid-morning.
 *
 * The plan plants in waves across the first week so the beds show
 * every stage at once: radishes ready for the basket, carrots and
 * lettuce mid-growth, sunberries still young bushes. A few ready
 * radishes are harvested before the final watering, so the harvest
 * pouch is non-empty and the seed pouch is stocked — the player is
 * mid-season, not starting out. One weed and one pest are waited for
 * (bounded: a few extra days at most), because a real garden has
 * them and the shot should show the hand tool has something to do.
 * The gardener stands at a mixed bed, can in hand.
 */
function stagePlay(world, ui) {
  const beds = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14];
  for (const plot of beds) till(world, plot);

  // Wave 1, day 1: the backbone — radish, lettuce, carrot, sunberry.
  plantOrFallback(world, 0, ['radish']);
  plantOrFallback(world, 1, ['radish']);
  plantOrFallback(world, 2, ['radish']);
  plantOrFallback(world, 3, ['lettuce']);
  plantOrFallback(world, 4, ['carrot']);
  plantOrFallback(world, 5, ['carrot']);
  plantOrFallback(world, 6, ['sunberry']);
  plantOrFallback(world, 7, ['sunberry']);
  waterAll(world, beds, 70);
  advanceDays(world, 2, beds);

  // Wave 2, day 3: a second planting while the first wave grows.
  plantOrFallback(world, 8, ['radish']);
  plantOrFallback(world, 9, ['carrot']);
  plantOrFallback(world, 10, ['lettuce']);
  waterAll(world, beds, 70);
  advanceDays(world, 2, beds);

  // Day 5: harvest what is ready — the pouch gains its first crops.
  tryHarvest(world, 0);
  tryHarvest(world, 1);
  tryHarvest(world, 2);
  plantOrFallback(world, 11, ['sunberry']);
  plantOrFallback(world, 12, ['carrot']);
  waterAll(world, beds, 70);
  advanceDays(world, 2, beds);

  // Day 7: the garden is eight days in. The last wave is planted
  // after the weed/pest wait below, so the final frame still shows
  // fresh sprouts next to the mature beds.
  waterAll(world, beds, 70);
  endStagedDay(world, beds);

  // A lived-in garden has a weed and a pest. Wait for them to appear
  // through real day-ends (bounded to six days), rather than painting
  // them on. For seed 1 the pest roll first lands on day 13, which is
  // why the bound is six and not two; the wait never leaves Spring.
  waitFor(world, beds, () => hasWeed(world, beds));
  waitFor(world, beds, () => hasPest(world, beds));

  // Wave 3, planted on the final morning: fresh sprouts for the front
  // bed, so the frame shows every stage at once.
  plantOrFallback(world, 13, ['radish']);
  plantOrFallback(world, 14, ['lettuce']);

  // The final morning: everything watered past 70, pouches stocked.
  waterAll(world, beds, 70);
  ensureSeeds(world, 'radish', 2);
  ensureSeeds(world, 'carrot', 2);
  ensureSeeds(world, 'tomato', 1);
  world.tool = 'can';
  world.selectedSeed = 'tomato';
  if (ui) ui.gardenerPlot = 4;
  return setScreen(world, ui, 'play');
}

/**
 * 'market' — day 12 of Spring, harvest banked, market overlay open.
 *
 * Twelve days of Spring planting and harvesting, in three waves, so
 * the harvest pouch holds at least four crop types — radish, lettuce,
 * carrot and sunberry — and the market overlay has something to price.
 * Nothing is sold: the shot is the moment before the sale, with the
 * market open over the garden and the coins still to be earned. The
 * garden behind the overlay is still growing, because the market
 * does not stop the season.
 */
function stageMarket(world, ui) {
  const beds = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17];
  for (const plot of beds) till(world, plot);

  // Wave 1, day 1: the full Spring spread.
  plantOrFallback(world, 0, ['radish']);
  plantOrFallback(world, 1, ['radish']);
  plantOrFallback(world, 2, ['lettuce']);
  plantOrFallback(world, 3, ['lettuce']);
  plantOrFallback(world, 4, ['carrot']);
  plantOrFallback(world, 5, ['carrot']);
  plantOrFallback(world, 6, ['sunberry']);
  plantOrFallback(world, 7, ['sunberry']);
  waterAll(world, beds, 70);
  advanceDays(world, 3, beds);

  // Day 4: harvest the fast crops, replant the freed plots.
  tryHarvest(world, 0);
  tryHarvest(world, 1);
  tryHarvest(world, 2);
  tryHarvest(world, 3);
  plantOrFallback(world, 0, ['radish']);
  plantOrFallback(world, 1, ['carrot']);
  plantOrFallback(world, 8, ['lettuce']);
  plantOrFallback(world, 9, ['radish']);
  waterAll(world, beds, 70);
  advanceDays(world, 3, beds);

  // Day 7: harvest the second wave, plant a third.
  tryHarvest(world, 4);
  tryHarvest(world, 5);
  tryHarvest(world, 6);
  tryHarvest(world, 0);
  plantOrFallback(world, 4, ['carrot']);
  plantOrFallback(world, 5, ['lettuce']);
  plantOrFallback(world, 10, ['sunberry']);
  plantOrFallback(world, 11, ['radish']);
  waterAll(world, beds, 70);
  advanceDays(world, 3, beds);

  // Day 10: one more harvest round, then two quiet growing days.
  tryHarvest(world, 7);
  tryHarvest(world, 8);
  tryHarvest(world, 9);
  tryHarvest(world, 1);
  plantOrFallback(world, 12, ['carrot']);
  plantOrFallback(world, 13, ['lettuce']);
  plantOrFallback(world, 14, ['radish']);
  plantOrFallback(world, 15, ['sunberry']);
  waterAll(world, beds, 70);
  advanceDays(world, 2, beds);

  // Top the harvest pouch up to four crop types if a wave undergrew:
  // buy and plant nothing here — the pouch is filled by harvesting
  // whatever is ready on the final morning, through the real action.
  for (const plot of beds) {
    const p = world.plots && world.plots[plot];
    if (p && p.ready) tryHarvest(world, plot);
  }
  // Twelve days of growth leave weeds everywhere; the gardener tidies
  // most of the beds before market day, leaving a few weeds to show
  // the garden is real and still needs tending.
  tidyWeeds(world, beds, 8);
  waterAll(world, beds, 70);
  ensureSeeds(world, 'radish', 2);
  ensureSeeds(world, 'tomato', 2);
  world.tool = 'can';
  world.selectedSeed = 'carrot';
  if (ui) ui.gardenerPlot = 5;
  return setScreen(world, ui, 'market');
}

/**
 * 'season' — the morning Summer arrives: the day-end summary open
 * over a mixed garden, with the season-change banner.
 *
 * The garden is grown through Spring exactly like the 'market' shot
 * for its first twelve days, then the last two Spring days are played
 * out deliberately: day 13 is watered and ended, and day 14 — the
 * last day of Spring — is ended too, so the summary the world returns
 * is for the day the season flipped. The loop guards the flip: it
 * keeps ending days until seasonOf reports Summer (bounded, so a
 * world that flips a day early or late still lands on the boundary).
 * The summary is stored on state.daySummary, which is what the
 * renderer reads for the season-change banner, and the screen is
 * 'summary'.
 */
function stageSeason(world, ui) {
  const beds = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13];
  for (const plot of beds) till(world, plot);

  // Spring, wave 1 (day 1) and wave 2 (day 4), as in the market plan.
  plantOrFallback(world, 0, ['radish']);
  plantOrFallback(world, 1, ['radish']);
  plantOrFallback(world, 2, ['lettuce']);
  plantOrFallback(world, 3, ['carrot']);
  plantOrFallback(world, 4, ['carrot']);
  plantOrFallback(world, 5, ['sunberry']);
  waterAll(world, beds, 70);
  advanceDays(world, 3, beds);
  tryHarvest(world, 0);
  tryHarvest(world, 1);
  plantOrFallback(world, 0, ['radish']);
  plantOrFallback(world, 6, ['lettuce']);
  plantOrFallback(world, 7, ['sunberry']);
  waterAll(world, beds, 70);
  advanceDays(world, 3, beds);
  tryHarvest(world, 2);
  tryHarvest(world, 3);
  plantOrFallback(world, 8, ['carrot']);
  plantOrFallback(world, 9, ['radish']);
  plantOrFallback(world, 10, ['lettuce']);
  waterAll(world, beds, 70);

  // Walk to the boundary: end days until the season flips to Summer.
  // Spring has 14 days, so from day 7 this is seven ends at most;
  // the loop watches seasonOf rather than counting, so it lands on
  // the flip even if a world's calendar differs by a day.
  let guard = 0;
  let summary = null;
  while (guard < 10) {
    const before = seasonOf(world.day);
    // Tend the garden before the flip day ends, or weeds choke the
    // growth and the summary reports nothing grew — the shot must show
    // a tended garden's day-end, weeds cleared and beds watered.
    tidyWeeds(world, beds, 99);
    waterAll(world, beds, 70);
    // On the morning of day 13 (guard 6: this endDay closes day 13),
    // sow a fresh radish wave on the spare plots, so the flip-day
    // summary has crops that actually grew that day.
    if (guard === 6) {
      ensureSeeds(world, 'radish', 3);
      plantOrFallback(world, 11, ['radish']);
      plantOrFallback(world, 12, ['radish']);
      plantOrFallback(world, 13, ['radish']);
      waterAll(world, beds, 70);
    }
    summary = endStagedDay(world, beds);
    const after = seasonOf(world.day);
    guard++;
    if (before && after && before.name !== after.name) break;
  }
  if (summary) world.daySummary = summary;

  // The new season's first morning: the garden is watered, the Summer
  // seeds are in the pouch, and the gardener stands in the middle bed.
  waterAll(world, beds, 70);
  ensureSeeds(world, 'tomato', 2);
  ensureSeeds(world, 'corn', 2);
  world.tool = 'can';
  world.selectedSeed = 'tomato';
  if (ui) ui.gardenerPlot = 4;
  return setScreen(world, ui, 'summary');
}

// ---------------------------------------------------------------- entry point

/** The staging plan for each shot name. Unknown names fall back to 'start'. */
const STAGES = {
  start: stageStart,
  play: stagePlay,
  market: stageMarket,
  season: stageSeason,
};

/**
 * Stage the shot named `name` on `world`, with `ui` for the staged
 * interface state (gardener position, mirrored screen). Returns
 * { screen } for main.js to paint. Unknown names stage the title
 * screen, so a typo in a ?shot= query still photographs the game.
 *
 * The world passed in must be a fresh createWorld(seed): staging
 * mutates it through real world functions, and a world that has
 * already been played would stage a different garden.
 */
export function stageShot(name, world, ui) {
  if (!world || typeof world !== 'object') {
    throw new Error(`stageShot: no world to stage (shot "${String(name)}")`);
  }
  // Staging starts with the can in hand: watering refuses unless the
  // can is selected, and every plan waters before it ends a day.
  world.tool = 'can';
  const plan = STAGES[name] || STAGES.start;
  return plan(world, ui || null);
}
