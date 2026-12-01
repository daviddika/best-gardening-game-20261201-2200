// ============================================================================
// Sunnybrook Garden — seasons.js
// ----------------------------------------------------------------------------
// The calendar: four seasons of 14 days each (a 56-day year), and the
// daily weather that drives the water/growth loop.
//
// The calendar is deliberately simple and fully deterministic:
//   * Day 1 is Spring, day 1 of Year 1. There is no day 0.
//   * seasonOf(day) is pure arithmetic — no tables, no state — so any
//     part of the game can ask "what season is day N?" for free.
//   * Weather for day D is derived from hashSeed(worldSeed, D): the same
//     world always has the same weather on the same day, which is what
//     makes screenshots reproducible and bug reports re-playable.
//
// Weather kinds and what they do (the numbers live in config.js):
//   sunny   — a bright day. Water drains 25. The default day.
//   cloudy  — a soft grey day. Water drains 15. Gentle on the garden.
//   rain    — a rainy day. No drain; instead every plot gains 60 water
//             (capped at 100) and no watering is needed. Crops still
//             grow normally — rain is a gift, not a penalty.
//   heat    — a heat wave. Water drains 40 (the harshest drain), but a
//             crop that stays watered grows 10% faster. Risk/reward.
//
// Seasonal weather weighting: rain is common in Spring, heat waves only
// happen in Summer, Winter is mostly cloudy with the occasional sunny
// break. The weights are the only place the seasons touch the weather;
// the draw itself is a single seeded roll per day, so the sequence is
// fixed per world seed and can be previewed (weatherFor for tomorrow
// is shown in the HUD and in the endDay summary).
//
// Weather table (weights must sum to 1 per season):
//   Spring: sunny .45, cloudy .30, rain .25, heat .00
//   Summer: sunny .50, cloudy .20, rain .10, heat .20
//   Autumn: sunny .35, cloudy .40, rain .25, heat .00
//   Winter: sunny .25, cloudy .55, rain .20, heat .00
//
// Icons: each weather kind has a single emoji icon and a short label,
// so the HUD, the day summary and the forecast can all render the same
// weather the same way without duplicating strings.
// ============================================================================

import {
  DAYS_PER_SEASON,
  SEASONS_PER_YEAR,
  DAYS_PER_YEAR,
  SEASON_NAMES,
  SEASON_COLOURS,
  WEATHER_DRAIN,
  WEATHER_RAIN_GAIN,
  HEAT_GROWTH_MULT,
  WATER_MAX,
  SEASON_GUIDES,
} from './config.js';
import { RNG, hashSeed3 } from './random.js';

// ---------------------------------------------------------------------------
// Season calendar
// ---------------------------------------------------------------------------

/**
 * @typedef {Object} SeasonInfo
 * @property {string} name - Season name: 'Spring' | 'Summer' | 'Autumn' | 'Winter'.
 * @property {number} index - Season index 0..3 (0 = Spring).
 * @property {number} dayInSeason - Day within the season, 1..14.
 * @property {number} daysLeft - Days remaining in the season, including today.
 * @property {number} year - Year number, starting at 1.
 * @property {string} colour - The season's accent colour (hex).
 * @property {string} short - 3-letter season abbreviation.
 */

/**
 * Which season a day falls in, and where inside it.
 * Pure arithmetic, no state: day 1 -> Spring 1 / Year 1; day 14 ->
 * Spring 14; day 15 -> Summer 1; day 56 -> Winter 14; day 57 ->
 * Spring 1 / Year 2. Days before 1 are clamped to day 1 (a defensive
 * choice: the game never produces them, but a screenshot script that
 * probes seasonOf(0) gets a sane answer instead of a crash).
 *
 * @param {number} day - Day number, 1-based.
 * @returns {SeasonInfo}
 */
export function seasonOf(day) {
  const d = Math.max(1, Math.floor(day) || 1);
  const zeroBased = d - 1;
  const year = Math.floor(zeroBased / DAYS_PER_YEAR) + 1;
  const dayOfYear = zeroBased % DAYS_PER_YEAR; // 0..55
  const index = Math.floor(dayOfYear / DAYS_PER_SEASON); // 0..3
  const dayInSeason = (dayOfYear % DAYS_PER_SEASON) + 1; // 1..14
  const daysLeft = DAYS_PER_SEASON - dayInSeason + 1;
  const name = SEASON_NAMES[index];
  return {
    name,
    index,
    dayInSeason,
    daysLeft,
    year,
    colour: SEASON_COLOURS[name],
    short: name.slice(0, 3),
  };
}

/**
 * True if `day` is the first day of its season (dayInSeason === 1).
 * The renderer plays the season-change banner on these days, and
 * endDay() uses it to detect a season transition.
 *
 * @param {number} day - Day number, 1-based.
 * @returns {boolean}
 */
export function isFirstDayOfSeason(day) {
  return seasonOf(day).dayInSeason === 1;
}

/**
 * True if `day` is the last day of its season (dayInSeason === 14).
 * The Summer Festival is judged on the last day of Summer, and the
 * seed shop's "last chance" hint appears on these days.
 *
 * @param {number} day - Day number, 1-based.
 * @returns {boolean}
 */
export function isLastDayOfSeason(day) {
  return seasonOf(day).dayInSeason === DAYS_PER_SEASON;
}

/**
 * The day number on which a given season of a given year starts.
 * @param {number} seasonIndex - 0..3 (0 = Spring).
 * @param {number} [year=1] - Year number, 1-based.
 * @returns {number} First day number of that season/year.
 */
export function seasonStartDay(seasonIndex, year = 1) {
  const idx = ((seasonIndex % SEASONS_PER_YEAR) + SEASONS_PER_YEAR) % SEASONS_PER_YEAR;
  return (year - 1) * DAYS_PER_YEAR + idx * DAYS_PER_SEASON + 1;
}

/**
 * The day number on which a given season of a given year ends.
 * @param {number} seasonIndex - 0..3.
 * @param {number} [year=1] - Year number, 1-based.
 * @returns {number} Last day number of that season/year.
 */
export function seasonEndDay(seasonIndex, year = 1) {
  return seasonStartDay(seasonIndex, year) + DAYS_PER_SEASON - 1;
}

/**
 * Human-readable date label for a day, e.g. "Spring 7, Year 1" or
 * "Summer 14, Year 2". Used by the HUD, the day summary and the log.
 *
 * @param {number} day - Day number, 1-based.
 * @returns {string} e.g. "Spring 7, Year 1".
 */
export function dayLabel(day) {
  const s = seasonOf(day);
  return `${s.name} ${s.dayInSeason}, Year ${s.year}`;
}

/**
 * Short date label, e.g. "Spr 7". For tight HUD spaces.
 * @param {number} day - Day number, 1-based.
 * @returns {string} e.g. "Spr 7".
 */
export function dayLabelShort(day) {
  const s = seasonOf(day);
  return `${s.short} ${s.dayInSeason}`;
}

// ---------------------------------------------------------------------------
// Weather
// ---------------------------------------------------------------------------

/**
 * @typedef {Object} Weather
 * @property {string} kind - 'sunny' | 'cloudy' | 'rain' | 'heat'.
 * @property {string} label - Short display label, e.g. 'Sunny'.
 * @property {string} icon - Emoji icon for the HUD.
 * @property {string} desc - One-line description of the day's effect.
 * @property {number} drain - Water drained from each plot today (0 for rain).
 * @property {number} rainGain - Water added to each plot today (0 unless rain).
 * @property {number} growthMult - Extra growth multiplier (1.1 on heat, else 1).
 * @property {string} season - Season the weather was rolled for.
 * @property {number} day - Day number the weather belongs to.
 */

/** Display data for each weather kind. */
export const WEATHER_INFO = {
  sunny: {
    kind: 'sunny',
    label: 'Sunny',
    icon: '☀️',
    desc: 'A bright sunny day. Water drains 25 — keep the can handy.',
  },
  cloudy: {
    kind: 'cloudy',
    label: 'Cloudy',
    icon: '☁️',
    desc: 'A soft grey day. Water drains only 15 — a gentle day for the garden.',
  },
  rain: {
    kind: 'rain',
    label: 'Rainy',
    icon: '🌧️',
    desc: 'Rain all day! Every plot gains 60 water. No watering needed.',
  },
  heat: {
    kind: 'heat',
    label: 'Heat Wave',
    icon: '🔥',
    desc: 'A scorching heat wave. Water drains 40, but watered crops grow 10% faster.',
  },
};

/** All weather kinds, in the order the weather table lists them. */
export const WEATHER_KINDS = Object.keys(WEATHER_INFO);

/**
 * Per-season weather weights. Each row is [kind, weight] and the weights
 * in a row sum to 1. The seasonal character:
 *   - Spring: wet and bright — the most rain, no heat at all.
 *   - Summer: hot and bright — the only season with heat waves.
 *   - Autumn: grey and wet — the cloudiest season, rain is common.
 *   - Winter: grey and cold — mostly cloudy, rare sun, no heat.
 * A weight of 0 means the kind never occurs in that season; the roll
 * simply never lands on it.
 */
export const SEASON_WEATHER_WEIGHTS = {
  Spring: [['sunny', 0.45], ['cloudy', 0.30], ['rain', 0.25], ['heat', 0.0]],
  Summer: [['sunny', 0.50], ['cloudy', 0.20], ['rain', 0.10], ['heat', 0.20]],
  Autumn: [['sunny', 0.35], ['cloudy', 0.40], ['rain', 0.25], ['heat', 0.0]],
  Winter: [['sunny', 0.25], ['cloudy', 0.55], ['rain', 0.20], ['heat', 0.0]],
};

/**
 * Roll the weather for a day, using the supplied RNG.
 *
 * The RNG is expected to be a per-day stream — world.js passes
 * `rngForDay(seed, day, salt)` — so the result is deterministic for a
 * given (seed, day). The roll itself is one weighted draw from the
 * current season's table. If the caller passes an RNG that has already
 * been used for other draws, the weather still comes out deterministic
 * for that stream position; but the canonical path is a fresh per-day
 * RNG, and that is what endDay() uses.
 *
 * The return value is a full Weather object (not just the kind), so
 * callers never have to look the label, icon or drain up themselves.
 *
 * @param {number} day - Day number, 1-based.
 * @param {RNG} rng - A seeded RNG (usually rngForDay(seed, day)).
 * @returns {Weather} The weather for that day.
 */
export function weatherFor(day, rng) {
  const season = seasonOf(day);
  const table = SEASON_WEATHER_WEIGHTS[season.name] || SEASON_WEATHER_WEIGHTS.Spring;
  // Default to a fresh deterministic stream if the caller did not pass one.
  // The salt 11 keeps this fallback stream independent of the streams
  // world.js uses for prices (salt 2) and weeds (salt 3).
  const stream = rng || new RNG(hashSeed3(1, day, 11));
  const kinds = table.map(([kind]) => kind);
  const weights = table.map(([, w]) => w);
  const kind = stream.weightedPick(kinds, weights) || 'sunny';
  return describeWeather(kind, day, season.name);
}

/**
 * Build a full Weather object for a known kind, without rolling.
 * Used by weatherFor() after the draw, and by tests / screenshot
 * scripts that want to describe a specific kind of day.
 *
 * @param {string} kind - 'sunny' | 'cloudy' | 'rain' | 'heat'.
 * @param {number} [day=1] - Day number the weather belongs to.
 * @param {string} [seasonName] - Season name (derived from day if omitted).
 * @returns {Weather}
 */
export function describeWeather(kind, day = 1, seasonName) {
  const info = WEATHER_INFO[kind] || WEATHER_INFO.sunny;
  const season = seasonName || seasonOf(day).name;
  return {
    kind: info.kind,
    label: info.label,
    icon: info.icon,
    desc: info.desc,
    drain: WEATHER_DRAIN[info.kind] ?? 0,
    rainGain: info.kind === 'rain' ? WEATHER_RAIN_GAIN : 0,
    growthMult: info.kind === 'heat' ? HEAT_GROWTH_MULT : 1,
    season,
    day,
  };
}

/**
 * The water change a plot undergoes from one day of weather, before
 * growth is considered: rain adds, everything else drains. The caller
 * (world.js endDay) applies this after the growth step, clamped to
 * [0, WATER_MAX]. Kept as a helper so the rule is testable in one place.
 *
 * @param {Object} plot - Plot state ({ water }).
 * @param {Weather|string} weather - Weather object or kind string.
 * @returns {number} The plot's new water level, clamped 0..100.
 */
export function applyWeatherToWater(plot, weather) {
  const kind = typeof weather === 'string' ? weather : weather.kind;
  let water = plot.water;
  if (kind === 'rain') {
    water = Math.min(WATER_MAX, water + WEATHER_RAIN_GAIN);
  } else {
    water = Math.max(0, water - (WEATHER_DRAIN[kind] ?? WEATHER_DRAIN.sunny));
  }
  return water;
}

/**
 * Preview the next `count` days of weather for a world seed, without
 * touching any game state. The HUD forecast and the endDay summary
 * both use this shape. Each entry is a full Weather object.
 *
 * @param {number} worldSeed - The world's seed.
 * @param {number} fromDay - First day to preview (1-based, inclusive).
 * @param {number} [count=3] - How many days to preview.
 * @returns {Weather[]} Weather for fromDay .. fromDay+count-1.
 */
export function forecast(worldSeed, fromDay, count = 3) {
  const out = [];
  for (let i = 0; i < count; i++) {
    const day = fromDay + i;
    out.push(weatherFor(day, new RNG(hashSeed3(worldSeed, day, 11))));
  }
  return out;
}

// ---------------------------------------------------------------------------
// Festival calendar & season guides
// ---------------------------------------------------------------------------

/**
 * The day number of the Summer Festival's final day in a given year.
 * The festival is judged at endDay() on Summer 14 — the last day of
 * Summer — so for Year 1 that is day 28. The HUD countdown uses this.
 *
 * @param {number} [year=1] - Year number, 1-based.
 * @returns {number} Day number of the festival's last day.
 */
export function festivalDay(year = 1) {
  return seasonEndDay(1, year);
}

/**
 * Days remaining until the festival deadline, from a given day.
 * Returns 0 on the festival day itself, and a negative number once
 * the festival for that year is over (so the HUD can show "next
 * year's festival in N days" by adding a year when negative).
 *
 * @param {number} day - Current day number, 1-based.
 * @returns {number} Days until the festival deadline (may be negative).
 */
export function daysUntilFestival(day) {
  const s = seasonOf(day);
  let deadline = festivalDay(s.year);
  if (deadline < day) deadline = festivalDay(s.year + 1);
  return deadline - day;
}

/**
 * Season guide lookup: planting advice, hazards and the season's top
 * tip. The data lives in config.js (SEASON_GUIDES); this accessor
 * keeps the lookup in the calendar module where the renderer expects
 * season answers to live. Unknown seasons fall back to Spring.
 *
 * @param {string} seasonName - e.g. 'Autumn'.
 * @returns {Object} The guide for that season.
 */
export function seasonGuide(seasonName) {
  // The table lives in config.js (SEASON_GUIDES) and is imported at
  // the top of this file; this accessor keeps season answers in the
  // calendar module, where the renderer expects to find them.
  return SEASON_GUIDES[seasonName] || SEASON_GUIDES.Spring;
}

// Re-export the guide table so `import { SEASON_GUIDES } from './seasons.js'` works.
export { SEASON_GUIDES } from './config.js';

// ---------------------------------------------------------------------------
// Weather streaks — reading the forecast like a gardener
// ---------------------------------------------------------------------------

/**
 * Count how many of the next `count` days (starting at `fromDay`)
 * will be rain, for a world seed. Gardeners plan around rain: a
 * rainy stretch means free water and no watering chores. The result
 * is deterministic per (seed, fromDay) because forecast() is.
 *
 * @param {number} worldSeed - The world's seed.
 * @param {number} fromDay - First day to count (1-based, inclusive).
 * @param {number} [count=7] - How many days to look ahead.
 * @returns {number} Number of rainy days in the window.
 */
export function countRainyDays(worldSeed, fromDay, count = 7) {
  return forecast(worldSeed, fromDay, count).filter((w) => w.kind === 'rain').length;
}

/**
 * Count how many of the next `count` days will be heat waves.
 * A heat stretch is the dangerous window: drain 40 a day, so every
 * plot needs watering daily or growth stalls.
 *
 * @param {number} worldSeed - The world's seed.
 * @param {number} fromDay - First day to count (1-based, inclusive).
 * @param {number} [count=7] - How many days to look ahead.
 * @returns {number} Number of heat-wave days in the window.
 */
export function countHeatDays(worldSeed, fromDay, count = 7) {
  return forecast(worldSeed, fromDay, count).filter((w) => w.kind === 'heat').length;
}

// ---------------------------------------------------------------------------
// Season & weather lore — flavour text for banners and the help screen
// ---------------------------------------------------------------------------

/**
 * One lore paragraph per season, shown on the season-change banner.
 * Flavour only — no numbers here, so it never goes stale when the
 * tuning changes.
 */
export const SEASON_LORE = {
  Spring: 'Spring comes to Sunnybrook on soft rain and bright mornings. The soil is warm, the weeds are waking up, and every seed you plant now has the whole year ahead of it. This is the season for radishes, lettuce, carrots — and for planting the sunberry bush that will feed you all year.',
  Summer: 'Summer arrives with long bright days and the first heat waves. Tomatoes ripen, corn stands tall, and the Summer Festival counts every coin you earn. Water twice on hot days, sell on high-price days, and do not let a heat wave catch your garden thirsty.',
  Autumn: 'Autumn turns the garden gold. The corn comes down, the pumpkins swell, and the cabbage goes in for Winter. Plant your pumpkin on Autumn 1 — eight days is a long time when the year is running out — and enjoy the cloudy days: slow drain, steady growth.',
  Winter: 'Winter quiets the garden. Most crops will not grow, the rain turns cold, and the days are short and grey. But the cabbage keeps growing, the sunberry bush keeps fruiting, and a wise gardener uses the quiet to rest the soil — hoe the empty plots, rebuild fertility, and be ready for Spring.',
};

/**
 * One lore line per weather kind, shown under the forecast.
 */
export const WEATHER_LORE = {
  sunny: 'A bright day. The garden drinks fast — keep the can close.',
  cloudy: 'A soft grey day. Slow drain, steady growth, a gardener\'s holiday.',
  rain: 'Rain all day. The sky waters the garden for free — put the can down.',
  heat: 'A scorching heat wave. Water twice, or watch growth stall.',
};

/**
 * Lore paragraph for a season (flavour text for the season banner).
 * @param {string} seasonName - e.g. 'Winter'.
 * @returns {string}
 */
export function seasonLore(seasonName) {
  return SEASON_LORE[seasonName] || SEASON_LORE.Spring;
}

/**
 * Lore line for a weather kind.
 * @param {string} kind - 'sunny' | 'cloudy' | 'rain' | 'heat'.
 * @returns {string}
 */
export function weatherLore(kind) {
  return WEATHER_LORE[kind] || WEATHER_LORE.sunny;
}
