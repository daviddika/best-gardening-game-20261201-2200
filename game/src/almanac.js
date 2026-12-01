// ===========================================================================
// almanac.js — the Garden Almanac (Guide screen) + ribbon awarding
// ---------------------------------------------------------------------------
// The guide overlay is the game's in-world reference book, opened with G
// or from the Quests overlay. Two tabs:
//
//   Crops tab   — every crop on one line: seasons it grows in, days to
//                  ripen, yield, sell price, profit per seed, and a
//                  one-line grower's tip. Everything a player needs to
//                  choose between "plant now" and "wait for the season".
//   Seasons tab — the current (or selected) season's guide card from
//                  SEASON_GUIDES (what to plant and why, hazards, the
//                  single best tip) plus the ribbon trophy shelf.
//
// Ribbon awarding lives here too: RIBBONS (config.js) already defines 12
// milestone predicates, but only the Festival Ribbon was ever awarded.
// awardNewRibbons(state) evaluates every predicate, records newly earned
// ribbons in state.ribbons (by display name, matching claimFestival),
// and returns their names so the caller can toast them. It is called
// after endDay, harvests and sales — the moments ribbons can be earned.
// Nothing here touches the wallet, the network, or the DOM: pure canvas
// drawing and pure state reads, so the guide is deterministic and safe
// to render in screenshots (it is not staged in shots, but it could be).
// ===========================================================================

import { CROPS, getCrop } from './crops.js';
import { RIBBONS, SEASON_GUIDES } from './config.js';
import { seasonOf } from './seasons.js';
import { gardenScore, xpToNextLevel, earnedRibbons as worldEarnedRibbons } from './world.js';
import {
  LAYOUT,
  overlayShell,
  text,
  fillRR,
  strokeRR,
  drawCrop,
  seasonColor,
} from './render.js';

// --- Grower's tips -----------------------------------------------------------
// Each crop carries its own `tip` in crops.js (the canonical in-game
// advice). The table shows it truncated to the tip column with fitLine,
// so a long tip never runs under the overlay edge.
export const TIP_COLUMN_WIDTH = 140;

// --- Weather guide -----------------------------------------------------------
// The four weather kinds, with what each one does to the garden. Shown
// as a footer line on the Seasons tab so the player can plan around it.
export const WEATHER_GUIDE = [
  { kind: 'Sunny', effect: 'Soil dries 25 water a day — water every other day.' },
  { kind: 'Cloudy', effect: 'Slow drain (15) — a calm, steady growing day.' },
  { kind: 'Rain', effect: 'Free water: +20 on every plot. Skip watering today.' },
  { kind: 'Heat wave', effect: 'Drains 40 a day! Water twice or lose growth.' },
];

export const SEASON_ORDER = ['Spring', 'Summer', 'Autumn', 'Winter'];

// --- Ribbons -----------------------------------------------------------------
// earnedRibbons(state) — every ribbon with its earned flag, for the shelf.
// The predicate evaluation lives in world.js (one source of truth); this
// wrapper adds the recorded-name check, so the Festival Ribbon shows as
// earned once claimFestival records it in state.ribbons.
export function earnedRibbons(state) {
  const recorded = (state && Array.isArray(state.ribbons)) ? state.ribbons : [];
  let holds = [];
  try { holds = worldEarnedRibbons(state) || []; } catch (e) { holds = []; }
  const heldIds = new Set(holds.map((r) => r.id));
  return RIBBONS.map((r) => ({
    id: r.id,
    name: r.name,
    desc: r.desc,
    earned: heldIds.has(r.id) || recorded.indexOf(r.name) >= 0,
  }));
}

// awardNewRibbons(state) — evaluate every ribbon predicate, record the
// newly earned ones in state.ribbons (by display name), and return the
// names that were just earned. Safe to call after any action; never
// throws, and never awards the same ribbon twice.
export function awardNewRibbons(state) {
  const fresh = [];
  if (!state || !Array.isArray(state.ribbons)) return fresh;
  for (const r of RIBBONS) {
    if (state.ribbons.indexOf(r.name) >= 0) continue;
    let holds = false;
    try { holds = !!(r.check && r.check(state)); } catch (e) { holds = false; }
    if (holds) {
      state.ribbons.push(r.name);
      fresh.push(r.name);
    }
  }
  return fresh;
}

// --- Layout helpers ----------------------------------------------------------
// wordWrap(ctx, str, maxW) — wraps a string into lines that fit maxW at
// the current canvas font. Used for the season tip box.
function wordWrap(ctx, str, maxW) {
  const words = String(str || '').split(/\s+/);
  const lines = [];
  let line = '';
  for (const w of words) {
    const test = line ? line + ' ' + w : w;
    if (ctx.measureText(test).width > maxW && line) {
      lines.push(line);
      line = w;
    } else {
      line = test;
    }
  }
  if (line) lines.push(line);
  return lines;
}

// fitLine(ctx, str, maxW) — truncates a string at a word boundary with
// '…' so it fits maxW at the current canvas font. Used for season-guide
// lines that must stay on one line inside the card.
function fitLine(ctx, str, maxW) {
  const s = String(str || '');
  if (ctx.measureText(s).width <= maxW) return s;
  const words = s.split(/\s+/);
  let out = '';
  for (const w of words) {
    const test = out ? out + ' ' + w : w;
    if (ctx.measureText(test + ' …').width > maxW) break;
    out = test;
  }
  return (out || words[0] || '') + ' …';
}


// drawGuide(ctx, state, ui) — paints the almanac into the overlay shell.
// Tabs live in ui.guideTab ('crops' | 'seasons'); the selected season on
// the Seasons tab lives in ui.guideSeason (defaults to the current one).
// Button rects are recorded in LAYOUT for ui.js hit-testing.
export function drawGuide(ctx, state, ui) {
  const L = LAYOUT;
  overlayShell(ctx, state, ui, '📖  Garden Almanac', 'Crops • Seasons • Ribbons   •   G or Esc to close');
  const ox = L.overlay.x;
  const oy = L.overlay.y;
  const ow = L.overlay.w;

  if (!ui.guideTab) ui.guideTab = 'crops';
  if (!ui.guideSeason) {
    try { ui.guideSeason = seasonOf(state.day).name; } catch (e) { ui.guideSeason = 'Spring'; }
  }
  const tab = ui.guideTab;

  // --- Tabs ---------------------------------------------------------------
  const tabY = oy + 48;
  const tabW = 150;
  const tabH = 30;
  const tabX1 = ox + 20;
  const tabX2 = ox + 180 + 10;
  const tabX3 = ox + 360;
  L.guideTabCrops = { x: tabX1, y: tabY, w: tabW, h: tabH };
  L.guideTabSeasons = { x: tabX2, y: tabY, w: tabW, h: tabH };
  L.guideTabStats = { x: tabX3, y: tabY, w: tabW, h: tabH };
  const tabFont = 'bold 14px system-ui, sans-serif';
  for (const [key, rect, label] of [
    ['crops', L.guideTabCrops, '🌱  Crops'],
    ['seasons', L.guideTabSeasons, '🏅  Seasons & Ribbons'],
    ['stats', L.guideTabStats, '📊  Stats'],
  ]) {
    const active = tab === key;
    fillRR(ctx, rect.x, rect.y, rect.w, rect.h, 8, active ? '#7ec850' : '#e8f5d8');
    strokeRR(ctx, rect.x, rect.y, rect.w, rect.h, 8, active ? '#558b2f' : '#c8e6a0', active ? 2 : 1);
    text(ctx, label, rect.x + rect.w / 2, rect.y + rect.h / 2 + 1, tabFont, active ? '#ffffff' : '#558b2f', 'center', 'middle');
  }
  // Season & ribbon counts on the tab row, right side.
  const ribbons = earnedRibbons(state);
  const earnedCount = ribbons.filter((r) => r.earned).length;
  text(ctx, '🏅 ' + earnedCount + ' / ' + ribbons.length + ' ribbons', ox + ow - 20, tabY + 15, '13px system-ui, sans-serif', '#8d6e63', 'right', 'middle');

  if (tab === 'crops') drawCropsTab(ctx, state, ui);
  else if (tab === 'seasons') drawSeasonsTab(ctx, state, ui, ribbons, earnedCount);
  else drawStatsTab(ctx, state, ui, ribbons, earnedCount);
}

// --- Crops tab ---------------------------------------------------------------
// One row per crop: icon + name, seasons, days, yield, sell price,
// profit per seed (yield × sell − seed cost), and the grower's tip.
function drawCropsTab(ctx, state, ui) {
  const L = LAYOUT;
  const ox = L.overlay.x;
  const top = L.overlay.y + 92;
  // Column x positions (content runs ox+20 .. ox+640).
  const cIcon = ox + 28;
  const cName = ox + 52;
  const cSeason = ox + 168;
  const cDays = ox + 296;
  const cYield = ox + 336;
  const cSell = ox + 378;
  const cProfit = ox + 440;
  const cTip = ox + 492;

  // Header row.
  const headFont = 'bold 12px system-ui, sans-serif';
  const headColor = '#8d6e63';
  text(ctx, 'Crop', cName, top, headFont, headColor, 'left');
  text(ctx, 'Seasons', cSeason, top, headFont, headColor, 'left');
  text(ctx, 'Days', cDays, top, headFont, headColor, 'center');
  text(ctx, 'Yield', cYield, top, headFont, headColor, 'center');
  text(ctx, 'Sell', cSell, top, headFont, headColor, 'center');
  text(ctx, 'Profit / seed', cProfit, top, headFont, headColor, 'center');
  text(ctx, "Grower's tip", cTip, top, headFont, headColor, 'left');
  ctx.strokeStyle = '#d7ccc8';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(ox + 20, top + 10);
  ctx.lineTo(ox + 640, top + 10);
  ctx.stroke();

  const rowH = 28;
  const bodyFont = '13px system-ui, sans-serif';
  const nameFont = 'bold 13px system-ui, sans-serif';
  const tipFont = '11px system-ui, sans-serif';
  CROPS.forEach((crop, i) => {
    const y = top + 20 + i * rowH;
    if (i % 2 === 0) {
      fillRR(ctx, ox + 20, y - 6, 620, rowH - 4, 6, 'rgba(124, 200, 80, 0.08)');
    }
    // Crop icon (a mid-growth plant) + name.
    drawCrop(ctx, crop.id, 2, cIcon - 8, y + 2, 22, 22, 0.6);
    text(ctx, crop.name, cName, y + 12, nameFont, '#4e342e', 'left');
    // Seasons it grows in (short names, comma separated).
    const seasons = (crop.seasons || []).map((s) => String(s).slice(0, 3)).join(', ');
    text(ctx, seasons, cSeason, y + 12, bodyFont, '#6d4c41', 'left');
    text(ctx, String(crop.days) + 'd', cDays, y + 12, bodyFont, '#4e342e', 'center');
    text(ctx, '×' + String(crop.yield), cYield, y + 12, bodyFont, '#4e342e', 'center');
    text(ctx, String(crop.sell) + 'c', cSell, y + 12, bodyFont, '#4e342e', 'center');
    const profit = crop.yield * crop.sell - crop.seedCost;
    text(ctx, (profit >= 0 ? '+' : '') + profit + 'c', cProfit, y + 12, 'bold 13px system-ui, sans-serif', profit >= 0 ? '#2e7d32' : '#c62828', 'center');
    text(ctx, fitLine(ctx, crop.tip || '', TIP_COLUMN_WIDTH), cTip, y + 12, tipFont, '#8d6e63', 'left');
  });

  // Footer: how to read the table + the perennial note.
  text(ctx, 'Profit = yield × sell price − seed cost, at base market prices (prices drift 80%–130% daily).', ox + 20, L.overlay.y + L.overlay.h - 16, '12px system-ui, sans-serif', '#8d6e63', 'left');
  text(ctx, '🌿 Sunberry is a perennial: it regrows after every harvest.', ox + 20, L.overlay.y + L.overlay.h - 34, '12px system-ui, sans-serif', '#558b2f', 'left');
}

// --- Seasons & Ribbons tab ---------------------------------------------------
// Top: four season chips. Middle: the selected season's guide card
// (what to plant and why, what to watch, the best tip). Bottom: the
// ribbon trophy shelf — 12 ribbons in 3 columns, earned ones green.
function drawSeasonsTab(ctx, state, ui, ribbons, earnedCount) {
  const L = LAYOUT;
  const ox = L.overlay.x;
  const oy = L.overlay.y;
  const ow = L.overlay.w;

  // Season chips.
  const chipY = oy + 92;
  const chipW = 148;
  const chipH = 26;
  const selSeason = ui.guideSeason || 'Spring';
  let currentSeason = 'Spring';
  try { currentSeason = seasonOf(state.day).name; } catch (e) { /* keep default */ }
  SEASON_ORDER.forEach((name, i) => {
    const x = ox + 20 + i * (chipW + 4);
    L['guideSeason_' + name] = { x, y: chipY, w: chipW, h: chipH };
    const active = name === selSeason;
    const col = seasonColor(name);
    fillRR(ctx, x, chipY, chipW, chipH, 13, active ? col : '#ffffff');
    strokeRR(ctx, x, chipY, chipW, chipH, 13, col, active ? 2 : 1);
    const label = (name === currentSeason ? '● ' : '') + name;
    text(ctx, label, x + chipW / 2, chipY + chipH / 2 + 1, 'bold 13px system-ui, sans-serif', active ? '#ffffff' : col, 'center', 'middle');
  });

  // Season guide card.
  const guide = SEASON_GUIDES[selSeason] || SEASON_GUIDES.Spring;
  const cardY = chipY + 36;
  fillRR(ctx, ox + 20, cardY, 620, 150, 10, '#fffde7');
  strokeRR(ctx, ox + 20, cardY, 620, 150, 10, '#ffe082', 1);
  text(ctx, '🌱  What to plant in ' + selSeason, ox + 34, cardY + 20, 'bold 14px system-ui, sans-serif', '#6d4c41', 'left');
  ctx.font = '12px system-ui, sans-serif';
  let gy = cardY + 38;
  for (const item of (guide.plant || []).slice(0, 4)) {
    const crop = getCrop(item.crop);
    const label = '• ' + (crop ? crop.name : item.crop) + ' — ' + item.why;
    text(ctx, fitLine(ctx, label, 592), ox + 34, gy, '12px system-ui, sans-serif', '#4e342e', 'left');
    gy += 17;
  }
  // Hazards + tip, inside the card's lower half (tip capped at 2 lines).
  const watch = '⚠ Watch: ' + (guide.watch || []).join('  ');
  text(ctx, fitLine(ctx, watch, 592), ox + 34, cardY + 112, '11px system-ui, sans-serif', '#b71c1c', 'left');
  ctx.font = '12px system-ui, sans-serif';
  const tipLines = wordWrap(ctx, '💡 ' + (guide.tip || ''), 592).slice(0, 2);
  tipLines.forEach((line, i) => {
    text(ctx, line, ox + 34, cardY + 128 + i * 14, '12px system-ui, sans-serif', '#558b2f', 'left');
  });

  // Ribbon shelf: 12 ribbons in 4 columns x 3 rows, earned ones green.
  // The shelf must end above the weather footer (overlay bottom - 14),
  // so 3 rows (not 4) with the card at 150px tall.
  const shelfY = cardY + 150;
  text(ctx, '🏅  Ribbons — ' + earnedCount + ' of ' + ribbons.length + ' earned', ox + 20, shelfY + 14, 'bold 13px system-ui, sans-serif', '#6d4c41', 'left');
  const chipW2 = 148;
  const chipH2 = 20;
  ribbons.forEach((r, i) => {
    const col = i % 4;
    const row = Math.floor(i / 4);
    const x = ox + 20 + col * (chipW2 + 8);
    const y = shelfY + 24 + row * (chipH2 + 4);
    fillRR(ctx, x, y, chipW2, chipH2, 10, r.earned ? '#e8f5e9' : '#f5f5f5');
    strokeRR(ctx, x, y, chipW2, chipH2, 10, r.earned ? '#7ec850' : '#e0e0e0', 1);
    const mark = r.earned ? '✓ ' : '· ';
    text(ctx, mark + r.name, x + 10, y + chipH2 / 2 + 1, '12px system-ui, sans-serif', r.earned ? '#2e7d32' : '#9e9e9e', 'left', 'middle');
  });

  // Weather footer (short form — one line).
  text(ctx, '☀ Sunny: dries 25/day  •  ☁ Cloudy: slow drain  •  🌧 Rain: +20 free water  •  🔥 Heat: drains 40/day', ox + 20, L.overlay.y + L.overlay.h - 14, '11px system-ui, sans-serif', '#8d6e63', 'left');
}

// --- Stats tab ---------------------------------------------------------------
// Two columns of lifetime numbers: what the garden has done (left) and
// where it stands right now (right). Everything reads straight off the
// state the world already tracks — no extra bookkeeping.
function drawStatsTab(ctx, state, ui, ribbons, earnedCount) {
  const L = LAYOUT;
  const ox = L.overlay.x;
  const oy = L.overlay.y;
  const stats = (state && state.stats) || {};
  const quests = (state && state.quests) || [];
  const claimed = quests.filter((q) => q && q.claimed).length;
  const fest = (state && state.festival) || {};
  let score = 0;
  try { score = gardenScore(state); } catch (e) { score = state.coins || 0; }
  let toNext = 0;
  try { toNext = xpToNextLevel(state); } catch (e) { toNext = 0; }

  const rowH = 34;
  const top = oy + 104;
  const labelFont = '13px system-ui, sans-serif';
  const valueFont = 'bold 15px system-ui, sans-serif';

  // Left column: lifetime totals.
  text(ctx, '📊  Lifetime', ox + 20, top, 'bold 14px system-ui, sans-serif', '#6d4c41', 'left');
  const left = [
    ['Seeds planted', String(stats.planted || 0)],
    ['Plots watered', String(stats.watered || 0)],
    ['Crops harvested', String(stats.harvested || 0)],
    ['Coins earned from sales', String(stats.earned || 0) + 'c'],
    ['Quests claimed', String(claimed) + ' / ' + quests.length],
    ['Days played', 'Day ' + (state.day || 1)],
  ];
  left.forEach(([label, value], i) => {
    const y = top + 26 + i * rowH;
    if (i % 2 === 0) fillRR(ctx, ox + 20, y - 14, 300, rowH - 6, 6, 'rgba(124, 200, 80, 0.08)');
    text(ctx, label, ox + 32, y, labelFont, '#6d4c41', 'left', 'middle');
    text(ctx, value, ox + 308, y, valueFont, '#4e342e', 'right', 'middle');
  });

  // Right column: right now.
  text(ctx, '🌻  Right now', ox + 340, top, 'bold 14px system-ui, sans-serif', '#6d4c41', 'left');
  const right = [
    ['Coins in pocket', String(state.coins || 0) + 'c'],
    ['Level', 'Lv ' + (state.level || 1) + (toNext > 0 ? '  (' + (state.xp || 0) + ' XP, ' + toNext + ' to next)' : '  (max)')],
    ['Garden score', String(score)],
    ['Best score (this browser)', String(ui.bestScore || score)],
    ['Festival progress', String(fest.earned || 0) + ' / ' + (fest.target || 300) + 'c' + (fest.done ? '  ✓ won!' : '')],
    ['Ribbons earned', String(earnedCount) + ' / ' + ribbons.length],
  ];
  right.forEach(([label, value], i) => {
    const y = top + 26 + i * rowH;
    if (i % 2 === 0) fillRR(ctx, ox + 340, y - 14, 300, rowH - 6, 6, 'rgba(124, 200, 80, 0.08)');
    text(ctx, label, ox + 352, y, labelFont, '#6d4c41', 'left', 'middle');
    text(ctx, value, ox + 628, y, valueFont, '#4e342e', 'right', 'middle');
  });

  // Footer: what the numbers are for.
  text(ctx, 'Garden score = coins + harvest value + 25/level. Festival: 300c from sales by end of Summer.', ox + 20, L.overlay.y + L.overlay.h - 16, '11px system-ui, sans-serif', '#8d6e63', 'left');
}
