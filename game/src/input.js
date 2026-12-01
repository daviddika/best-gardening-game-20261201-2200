// ============================================================================
// Sunnybrook Garden — input.js  (Builder B: mouse + keyboard input)
// ----------------------------------------------------------------------------
// Pointer + keyboard handling for the whole game. Hit-tests against the
// button lists ui.js builds from LAYOUT (the same geometry render.js draws),
// so a drawn button is clickable exactly where it looks clickable.
//
// Pointer flow (handlePointer):
//   'move' -> update hover (plot highlight, gardener position, button hover)
//   'down' -> remember press point (for click-vs-drag) + play click sfx
//   'up'   -> if it was a click (small movement), dispatch:
//             1. overlay buttons (shop/market/quests/summary/title) first
//             2. HUD buttons (mute)
//             3. panel buttons (tools, seeds, harvest, Shop/Market/Quests/End Day)
//             4. garden plots (plant / water / hoe / harvest / clear)
//             5. anywhere else -> nothing (but still returns a result)
//
// Plot action rules (tool + plot state decide the action):
//   - plot.ready              -> harvest, whatever the tool is
//   - plot has weed or pest   -> hoe/sickle clears it (can waters around it)
//   - tool 'hoe', !tilled     -> hoePlot (till the soil)
//   - tool 'can', crop, dry   -> waterPlot (+ droplet particles)
//   - tilled + empty + seed   -> plantCrop (any tool except sickle)
//   - tool 'sickle', crop     -> harvest only when ready, else a hint
// Every action calls the matching world.js function, pushes a message to
// state.log, spawns particles, and returns {action, sfx} for main.js so the
// audio system can play the right sound. Nothing here touches the DOM.
// ============================================================================

import {
  plantCrop, waterPlot, hoePlot, clearPlot, harvestPlot,
  sellHarvest, sellAllHarvest, buySeeds, endDay, claimQuest,
} from './world.js';
import { LAYOUT, CROP_ORDER, cropName, seedCostOf, inRect, plotRect, bedColOfPlot, addParticles, bindParticleSink } from './render.js';
import {
  createUI, openScreen, closeScreen, isOverlayScreen, toast, HINTS,
  allButtons, hitButton, hitPlot, updateHover, cycleSeed,
  shopAffordability, marketTotals, questProgress,
} from './ui.js';
import { awardNewRibbons } from './almanac.js';

// --- Ribbon awarding ---------------------------------------------------------
// awardRibbons(state, ui) — after any action that can earn a ribbon
// (harvest, sale, end of day, quest claim), check the RIBBONS predicates
// and toast each newly earned ribbon. Never throws.
function awardRibbons(state, ui) {
  try {
    const fresh = awardNewRibbons(state) || [];
    for (const name of fresh) toast(ui, '🏅 Ribbon earned: ' + name + '!');
    return fresh;
  } catch (e) {
    return [];
  }
}

// Re-export createUI so main.js can import input + ui from one place.
export { createUI };

// --- Pointer press bookkeeping (click vs drag) ------------------------------
// A press counts as a click if the pointer moved less than this many px.
export const CLICK_SLOP_PX = 10;

let pressPoint = null;   // {x, y} of the last 'down', module-local
let pressButton = null;  // button id pressed (for press feedback)

// --- Result helper ----------------------------------------------------------
function result(action, sfx, extra) {
  return Object.assign({ action: action || 'none', sfx: sfx || null }, extra || {});
}

// --- Log helper -------------------------------------------------------------
// Pushes a message onto state.log (capped at 40 entries) and shows a toast
// for the important ones. World functions already log their own lines, so
// logIfSilent() only adds ours when the world stayed silent — no duplicates.
export function pushLog(state, msg, showToast) {
  if (!state) return;
  if (!Array.isArray(state.log)) state.log = [];
  state.log.push(String(msg));
  if (state.log.length > 40) state.log.splice(0, state.log.length - 40);
  if (showToast && state._ui) toast(state._ui, msg);
}
export function logIfSilent(state, beforeLen, msg) {
  if (!state || !Array.isArray(state.log)) { pushLog(state, msg); return; }
  if (state.log.length === beforeLen) pushLog(state, msg);
}
// World actions return {ok, msg} (harvest adds cropId/qty, sell adds
// earned, sellAll returns {earned, lines}). `failed(res)` is the one
// check every dispatch uses — a result object is truthy even on failure.
export function failed(res) {
  return !res || res.ok === false;
}

// --- Tool helpers -----------------------------------------------------------
export function setTool(state, ui, tool) {
  if (!state) return null;
  const valid = ['hoe', 'can', 'sickle'];
  if (valid.indexOf(tool) < 0) return state.tool;
  state.tool = tool;
  if (ui) ui.lastAction = { action: 'tool', sfx: 'click' };
  return tool;
}

export function selectSeed(state, ui, cropId) {
  if (!state) return null;
  if (CROP_ORDER.indexOf(cropId) < 0) return state.selectedSeed;
  state.selectedSeed = cropId;
  if (ui) {
    ui.selectedSeed = cropId;
    toast(ui, cropName(cropId) + ' selected — click a tilled plot to plant it.');
  }
  return cropId;
}

// ============================================================================
// handlePointer(state, ui, x, y, kind)
// kind: 'move' | 'down' | 'up'. Coordinates are canvas-logical (1280x480)
// — main.js must scale client coords into canvas coords before calling.
// Returns {action, sfx} — main.js plays sfx via audio.js and may use action
// for analytics / tutorial triggers. Never throws: every dispatch is guarded.
// ============================================================================
export function handlePointer(state, ui, x, y, kind) {
  if (!state || !ui) return result('none', null);
  if (typeof x !== 'number' || typeof y !== 'number' || !isFinite(x) || !isFinite(y)) {
    return result('none', null);
  }
  x = Math.max(0, Math.min(1280, x));
  y = Math.max(0, Math.min(480, y));
  bindParticleSink(ui);
  state._ui = ui; // lets pushLog show toasts; never persisted by world.js

  if (kind === 'move' || kind === 'hover') {
    // 'hover' = pointer moving with no button held (main.js sends this);
    // 'move' = pointer moving WHILE held down — a drag repeats the tool
    // on each new plot it crosses, so watering a row is one press.
    updateHover(ui, x, y, state);
    if (kind === 'move') return dragTool(state, ui, x, y);
    return result('hover', null);
  }

  if (kind === 'down') {
    pressPoint = { x, y };
    const btn = hitButton(state, ui, x, y);
    pressButton = btn ? btn.id : null;
    updateHover(ui, x, y, state);
    ui._dragPlot = null; // fresh drag: the next 'move' may act again
    return result('press', 'click');
  }

  if (kind === 'up') {
    // Click-vs-drag: ignore releases far from the press point.
    if (pressPoint) {
      const moved = Math.hypot(x - pressPoint.x, y - pressPoint.y);
      pressPoint = null;
      if (moved > CLICK_SLOP_PX) {
        pressButton = null;
        ui._dragPlot = null;
        return result('drag', null);
      }
    }
    pressButton = null;
    ui._dragPlot = null;
    updateHover(ui, x, y, state);
    try {
      return dispatchClick(state, ui, x, y);
    } catch (e) {
      pushLog(state, 'Hmm, that did not work — try again.');
      return result('error', 'error');
    }
  }
  return result('none', null);
}

// Drag-repeat: while the pointer is held down, apply the current tool to
// each NEW plot the pointer crosses (tracked in ui._dragPlot so wiggling
// on one plot cannot farm fertility or water). Returns the action result
// for the plot, or a hover result when the pointer is not over a plot /
// the plot was already drag-handled. Only on the play screen.
export function dragTool(state, ui, x, y) {
  const screen = (state && state.screen) || ui.screen || 'title';
  if (screen !== 'play') return result('hover', null);
  const plotIdx = hitPlot(x, y);
  if (plotIdx == null) return result('hover', null);
  if (ui._dragPlot === plotIdx) return result('hover', null);
  ui._dragPlot = plotIdx;
  // Dragging never harvests (too easy to misclick a fortune away) and
  // never plants (seeds are spent deliberately); it waters, hoes and
  // clears — the repetitive chores. A plain click still does everything.
  const plot = (state.plots || [])[plotIdx];
  if (!plot) return result('hover', null);
  const tool = state.tool || 'can';
  if (plot.ready) return result('hover', null);
  if ((plot.weed || plot.pest) && tool !== 'can') return clickPlot(state, ui, plotIdx);
  if (tool === 'can' && plot.cropId && (plot.water || 0) < 100) return clickPlot(state, ui, plotIdx);
  if (tool === 'hoe' && !plot.cropId) return clickPlot(state, ui, plotIdx);
  return result('hover', null);
}

// --- Click dispatch ---------------------------------------------------------
function dispatchClick(state, ui, x, y) {
  const screen = (state && state.screen) || ui.screen || 'title';

  // 1) Overlay buttons first — they sit on top of the garden.
  const btn = hitButton(state, ui, x, y);
  if (btn) return dispatchButton(state, ui, btn);

  // 2) Title screen: any click outside the start button still starts the
  //    game (the title says "Click ... to start"), except clicks on the HUD.
  if (screen === 'title') {
    return startGame(state, ui);
  }

  // 3) Garden plots (play screen only — overlays cover the garden, and the
  //    panel/HUD buttons were already tested above).
  if (screen === 'play' || screen === 'summary') {
    if (screen === 'play') {
      const plotIdx = hitPlot(x, y);
      if (plotIdx != null) return clickPlot(state, ui, plotIdx);
    }
  }

  // 4) Clicked empty space: nothing, but keep the hover state fresh.
  return result('none', null);
}

// --- Button dispatch --------------------------------------------------------
// One switch for every button id ui.js can build. Each branch calls the
// matching world.js function, logs, spawns particles and returns {action,sfx}.
function dispatchButton(state, ui, btn) {
  const action = btn.action;
  const data = btn.data;

  switch (action) {
    case 'start':
      return startGame(state, ui);

    case 'close':
      return closeOverlay(state, ui);

    case 'continue':
      return closeOverlay(state, ui);

    case 'tool': {
      setTool(state, ui, data);
      const label = data === 'can' ? 'Watering Can' : data === 'hoe' ? 'Hoe' : 'Sickle';
      pushLog(state, label + ' equipped.');
      return result('tool', 'click', { tool: data });
    }

    case 'select-seed':
      selectSeed(state, ui, data);
      return result('select-seed', 'click', { seed: data });

    case 'open-shop':
      openScreen(ui, 'shop');
      state.screen = 'shop';
      pushLog(state, 'Seed Shop opened.');
      return result('open-shop', 'click');

    case 'open-market':
      openScreen(ui, 'market');
      state.screen = 'market';
      pushLog(state, 'Market opened — sell your harvest!');
      return result('open-market', 'click');

    case 'open-quests':
      openScreen(ui, 'quests');
      state.screen = 'quests';
      pushLog(state, 'Quest board opened.');
      return result('open-quests', 'click');

    case 'open-guide':
      openScreen(ui, 'guide');
      state.screen = 'guide';
      pushLog(state, 'Garden Almanac opened — crops, seasons, ribbons.');
      return result('open-guide', 'click');

    case 'guide-tab':
      ui.guideTab = (data && data.tab) || 'crops';
      return result('guide-tab', 'click', { tab: ui.guideTab });

    case 'guide-season':
      ui.guideSeason = (data && data.season) || ui.guideSeason || 'Spring';
      ui.guideTab = 'seasons';
      return result('guide-season', 'click', { season: ui.guideSeason });

    case 'end-day':
      return doEndDay(state, ui);

    case 'buy-seeds': {
      const crop = data.crop;
      const qty = data.qty || 1;
      const cost = seedCostOf(crop) * qty;
      if ((state.coins || 0) < cost) {
        toast(ui, HINTS.notEnoughCoins + ' ' + cropName(crop) + ' x' + qty + ' costs ' + cost + 'c.');
        return result('buy-denied', 'error', { crop, qty, cost });
      }
      const beforeLen = (state.log || []).length;
      let res = null;
      try { res = buySeeds(state, crop, qty); } catch (e) { res = { ok: false, msg: String(e && e.message ? e.message : e) }; }
      if (failed(res)) {
        toast(ui, (res && res.msg) || HINTS.notEnoughCoins);
        return result('buy-denied', 'error', { crop, qty, cost });
      }
      logIfSilent(state, beforeLen, 'Bought ' + qty + 'x ' + cropName(crop) + ' seeds for ' + cost + 'c.');
      const r = seedRowRect(crop);
      addParticles(ui, r.x + r.w / 2, r.y + r.h / 2, 'coin', 8);
      toast(ui, 'Bought ' + qty + 'x ' + cropName(crop) + ' seeds!');
      return result('buy-seeds', 'coin', { crop, qty, cost });
    }

    case 'sell': {
      const crop = data.crop;
      const qty = ((state.harvest || {})[crop]) || 0;
      if (qty <= 0) {
        toast(ui, 'Nothing to sell — no ' + cropName(crop) + ' in your harvest basket.');
        return result('sell-denied', 'error', { crop });
      }
      const beforeLen = (state.log || []).length;
      let res = null;
      // sellHarvest needs the quantity: it sells exactly `qty` units.
      try { res = sellHarvest(state, crop, qty); } catch (e) { res = { ok: false, msg: String(e && e.message ? e.message : e) }; }
      if (failed(res)) {
        toast(ui, (res && res.msg) || 'Could not sell.');
        return result('sell-denied', 'error', { crop });
      }
      const earned = (res && res.earned) || 0;
      logIfSilent(state, beforeLen, 'Sold ' + qty + 'x ' + cropName(crop) + ' for ' + earned + 'c.');
      const r = marketRowRect(crop);
      addParticles(ui, r.x + r.w / 2, r.y + r.h / 2, 'coin', 10);
      toast(ui, 'Sold ' + qty + 'x ' + cropName(crop) + ' for +' + earned + 'c!');
      const newRibbons = awardRibbons(state, ui);
      return result('sell', newRibbons.length ? 'ribbon' : 'coin', { crop, qty, earned });
    }

    case 'sell-all': {
      const totals = marketTotals(state);
      if (totals.total <= 0) {
        toast(ui, 'Nothing to sell — harvest some crops first!');
        return result('sell-denied', 'error');
      }
      // sellAllHarvest returns {earned, lines} — NOT {ok, msg}.
      let res = null;
      try { res = sellAllHarvest(state); } catch (e) { res = { earned: 0, lines: [] }; }
      const earned = (res && res.earned) || 0;
      if (earned <= 0) {
        toast(ui, 'Nothing to sell — harvest some crops first!');
        return result('sell-denied', 'error');
      }
      addParticles(ui, 640, 260, 'coin', 16);
      toast(ui, 'Sold everything for +' + earned + 'c! 💰');
      const newRibbons = awardRibbons(state, ui);
      return result('sell-all', newRibbons.length ? 'ribbon' : 'coin', { earned });
    }

    case 'claim-quest': {
      const idx = data.index;
      const quests = state.quests || [];
      const q = quests[idx];
      if (!q) return result('claim-denied', 'error');
      // world.js: `done` = progress complete, `claimed` = reward paid.
      if (q.claimed) {
        toast(ui, 'Already claimed.');
        return result('claim-denied', null);
      }
      if (!q.done && (q.have || 0) < (q.need || 1)) {
        toast(ui, HINTS.questNotReady + ' (' + (q.have || 0) + '/' + (q.need || 1) + ')');
        return result('claim-denied', 'error');
      }
      const beforeLen = (state.log || []).length;
      let res = null;
      try { res = claimQuest(state, q.id != null ? q.id : idx); } catch (e) { res = { ok: false, msg: String(e && e.message ? e.message : e) }; }
      if (failed(res)) {
        toast(ui, (res && res.msg) || HINTS.questNotReady);
        return result('claim-denied', 'error');
      }
      logIfSilent(state, beforeLen, 'Quest complete! +' + (q.reward || 0) + 'c reward.');
      addParticles(ui, 560, 200, 'sparkle', 12);
      toast(ui, HINTS.questClaimed + ' +' + (q.reward || 0) + 'c');
      const newRibbons = awardRibbons(state, ui);
      return result('claim-quest', newRibbons.length ? 'ribbon' : 'quest', { questId: q.id, reward: q.reward });
    }

    case 'mute': {
      state.muted = !state.muted;
      if (ui) ui.mutedFlash = ui.time || 0;
      pushLog(state, state.muted ? 'Sound muted. (M to unmute)' : 'Sound on!');
      return result('mute', null, { muted: !!state.muted });
    }

    default:
      return result('none', null);
  }
}

// --- Screen transitions -----------------------------------------------------
export function startGame(state, ui) {
  openScreen(ui, 'play');
  state.screen = 'play';
  if (state.day == null) state.day = 1;
  if (!state.tool) state.tool = 'can';
  if (!state.selectedSeed) state.selectedSeed = 'radish';
  pushLog(state, 'Welcome to your garden! Plant seeds, water them, harvest and sell.');
  return result('start', 'click');
}

export function closeOverlay(state, ui) {
  closeScreen(ui);
  state.screen = 'play';
  return result('close', 'click');
}

export function doEndDay(state, ui) {
  let summary = null;
  try { summary = endDay(state); } catch (e) { summary = null; }
  state.daySummary = summary || state.daySummary || null;
  openScreen(ui, 'summary');
  state.screen = 'summary';
  addParticles(ui, 640, 200, 'leaf', 12);
  pushLog(state, HINTS.dayEnded);
  awardRibbons(state, ui);
  return result('end-day', 'dayEnd');
}

// --- Plot clicks ------------------------------------------------------------
// The heart of the game: one click does the right thing for the plot's state.
export function clickPlot(state, ui, plotIdx) {
  const plots = state.plots || [];
  const plot = plots[plotIdx];
  if (!plot) return result('none', 'error');
  const bc = bedColOfPlot(plotIdx);
  const r = plotRect(bc.bed, bc.col);
  const cx = r.x + r.w / 2;
  const cy = r.y + r.h / 2;
  ui.gardenerPlot = plotIdx;
  const tool = state.tool || 'can';

  // 1) Ready crops harvest first, whatever tool is held.
  if (plot.ready) {
    const beforeLen = (state.log || []).length;
    let res = null;
    try { res = harvestPlot(state, plotIdx); } catch (e) { res = { ok: false, msg: String(e && e.message ? e.message : e) }; }
    if (failed(res)) {
      toast(ui, (res && res.msg) || 'Not ready yet.');
      return result('harvest-denied', 'error', { plot: plotIdx });
    }
    logIfSilent(state, beforeLen, 'Harvested ' + cropName(plot.cropId) + ' from Bed ' + (bc.bed + 1) + '!');
    addParticles(ui, cx, cy, 'leaf', 10);
    addParticles(ui, cx, cy - 10, 'sparkle', 6);
    toast(ui, 'Harvested ' + (res.qty || '') + 'x ' + cropName(plot.cropId) + '! 🧺');
    const newRibbons = awardRibbons(state, ui);
    return result('harvest', newRibbons.length ? 'ribbon' : 'harvest', { plot: plotIdx, crop: plot.cropId, got: res.qty });
  }

  // 2) Weeds / pests: hoe or sickle clears them (clearPlot has no tool
  //    requirement in world.js); the can just waters around them.
  if (plot.weed || plot.pest) {
    if (tool === 'can') {
      toast(ui, 'Weeds/pests here — switch to the Hoe (1) or Sickle (3) to clear them.');
      return result('weed-hint', 'error', { plot: plotIdx });
    }
    const beforeLen = (state.log || []).length;
    let res = null;
    try { res = clearPlot(state, plotIdx); } catch (e) { res = { ok: false, msg: String(e && e.message ? e.message : e) }; }
    if (failed(res)) {
      toast(ui, (res && res.msg) || 'Nothing to clear.');
      return result('clear-denied', 'error', { plot: plotIdx });
    }
    logIfSilent(state, beforeLen, plot.pest ? HINTS.pestCleared : HINTS.weedCleared);
    addParticles(ui, cx, cy, 'leaf', 12);
    return result('clear', 'click', { plot: plotIdx });
  }

  // 3) Hoe on untilled soil tills it; hoe on tilled empty soil turns it
  //    (+15 fertility in world.js — the free "compost" action).
  if (tool === 'hoe' && !plot.cropId) {
    const wasTilled = !!plot.tilled;
    const beforeLen = (state.log || []).length;
    let res = null;
    try { res = hoePlot(state, plotIdx); } catch (e) { res = { ok: false, msg: String(e && e.message ? e.message : e) }; }
    if (failed(res)) {
      toast(ui, (res && res.msg) || 'Cannot hoe here.');
      return result('hoe-denied', 'error', { plot: plotIdx });
    }
    logIfSilent(state, beforeLen, wasTilled
      ? 'Turned the soil on Bed ' + (bc.bed + 1) + ' plot ' + (bc.col + 1) + ' — fertility up!'
      : 'Tilled Bed ' + (bc.bed + 1) + ' plot ' + (bc.col + 1) + '. Now plant a seed!');
    addParticles(ui, cx, r.y + r.h - 10, 'leaf', 8);
    return result('hoe', 'click', { plot: plotIdx });
  }

  // 4) Watering can on a growing crop. Water is 0..100; a fresh plot
  //    starts at 50 and growth needs >= 30, so "already watered" only
  //    applies at the 100 cap — otherwise top the plot up.
  if (tool === 'can' && plot.cropId) {
    if ((plot.water || 0) >= 100) {
      toast(ui, 'Fully watered already — it will grow overnight. 💧');
      return result('water-hint', null, { plot: plotIdx });
    }
    const beforeLen = (state.log || []).length;
    let res = null;
    try { res = waterPlot(state, plotIdx); } catch (e) { res = { ok: false, msg: String(e && e.message ? e.message : e) }; }
    if (failed(res)) {
      toast(ui, (res && res.msg) || 'Cannot water here.');
      return result('water-denied', 'error', { plot: plotIdx });
    }
    logIfSilent(state, beforeLen, 'Watered the ' + cropName(plot.cropId) + '. 💧');
    addParticles(ui, cx, r.y + 20, 'water', 14);
    return result('water', 'water', { plot: plotIdx });
  }

  // 6) Watering can on tilled empty soil: water does nothing — suggest planting.
  if (tool === 'can' && plot.tilled && !plot.cropId) {
    return plantOnPlot(state, ui, plotIdx, r);
  }

  // 7) Sickle on a growing (not ready) crop: too early.
  if (tool === 'sickle' && plot.cropId) {
    toast(ui, HINTS.notReady + ' (' + cropName(plot.cropId) + ')');
    return result('harvest-early', 'error', { plot: plotIdx });
  }

  // 8) Sickle / hoe on empty tilled soil: plant if a seed is selected.
  if (plot.tilled && !plot.cropId) {
    return plantOnPlot(state, ui, plotIdx, r);
  }

  // 9) Anything else (e.g. can on untilled soil): explain the hoe.
  if (!plot.tilled) {
    toast(ui, HINTS.needTilled);
    return result('till-hint', 'error', { plot: plotIdx });
  }
  return result('none', null);
}

// Plant the selected seed on an empty tilled plot. plantCrop() refuses
// with a plain message when the crop is out of season (or the plot is
// untilled / occupied / the seed is missing) — surface that message so
// the player learns why instead of seeing a generic hint.
export function plantOnPlot(state, ui, plotIdx, rect) {
  const seed = state.selectedSeed || ui.selectedSeed || 'radish';
  const owned = ((state.seeds || {})[seed]) || 0;
  if (owned <= 0) {
    toast(ui, HINTS.noSeedsLeft + ' (' + cropName(seed) + ')');
    return result('plant-denied', 'error', { plot: plotIdx, seed });
  }
  const beforeLen = (state.log || []).length;
  let res = null;
  try { res = plantCrop(state, plotIdx, seed); } catch (e) { res = { ok: false, msg: String(e && e.message ? e.message : e) }; }
  if (failed(res)) {
    toast(ui, (res && res.msg) || HINTS.needTilled);
    return result('plant-denied', 'error', { plot: plotIdx, seed });
  }
  logIfSilent(state, beforeLen, 'Planted ' + cropName(seed) + ' — water it so it grows!');
  const r = rect || plotRect(bedColOfPlot(plotIdx).bed, bedColOfPlot(plotIdx).col);
  addParticles(ui, r.x + r.w / 2, r.y + r.h / 2, 'leaf', 8);
  addParticles(ui, r.x + r.w / 2, r.y + 10, 'sparkle', 4);
  return result('plant', 'plant', { plot: plotIdx, seed });
}

// --- Overlay row rect helpers (mirror render.js layout) ---------------------
export function seedRowRect(cropId) {
  const i = CROP_ORDER.indexOf(cropId);
  return (LAYOUT.shopRows && LAYOUT.shopRows[i]) || { x: 160, y: 116, w: 760, h: 38 };
}
export function marketRowRect(cropId) {
  const i = CROP_ORDER.indexOf(cropId);
  return (LAYOUT.marketRows && LAYOUT.marketRows[i]) || { x: 160, y: 116, w: 760, h: 38 };
}

// ============================================================================
// KEYBOARD — handleKey(state, ui, key)
// ----------------------------------------------------------------------------
//   1 / 2 / 3        Hoe / Watering Can / Sickle
//   Q / W / E        same tools (alt row, for WASD hands)
//   Tab / Shift+Tab  cycle seed forward / backward
//   Arrow keys       move the hovered plot (gardener follows)
//   Space / Enter    start on title; Continue on summary; else water/plant
//                    the hovered plot (same as clicking it)
//   S                open Shop        K  open Market
//   U                open Quests      N  End Day
//   M                mute toggle      Esc close overlay / back to play
// Keys are matched case-insensitively; `key` may be e.key or e.code.
// Returns {action, sfx} like handlePointer. Never throws.
// ============================================================================

export const KEY_HELP = [
  ['1 / 2 / 3', 'Hoe / Can / Sickle'],
  ['Q / W / E', 'Tools (alt)'],
  ['Tab', 'Cycle seed'],
  ['Arrows', 'Move between plots'],
  ['Space / Enter', 'Start / use plot'],
  ['S / K / U', 'Shop / Market / Quests'],
  ['G', 'Guide / Almanac'],
  ['N', 'End Day'],
  ['M', 'Mute'],
  ['Esc', 'Close panel'],
];

export function handleKey(state, ui, key) {
  if (!state || !ui || key == null) return result('none', null);
  bindParticleSink(ui);
  state._ui = ui;
  const k = String(key).toLowerCase();
  const screen = (state && state.screen) || ui.screen || 'title';
  try {
    // --- Title screen: Enter / Space starts; anything else is ignored. ---
    if (screen === 'title') {
      if (k === 'enter' || k === ' ' || k === 'spacebar') return startGame(state, ui);
      if (k === 'm' || k === '0') return dispatchButton(state, ui, { action: 'mute' });
      return result('none', null);
    }

    // --- Esc closes any overlay (or does nothing on play). ---
    if (k === 'escape' || k === 'esc') {
      if (isOverlayScreen(screen)) return closeOverlay(state, ui);
      return result('none', null);
    }

    // --- Summary screen: Enter / Space continues to the next day. ---
    if (screen === 'summary') {
      if (k === 'enter' || k === ' ' || k === 'spacebar') return closeOverlay(state, ui);
      if (k === 'm' || k === '0') return dispatchButton(state, ui, { action: 'mute' });
      return result('none', null);
    }

    // --- Mute works everywhere ('M' per the key list; '0' is the legacy
    //     mute key main.js used to document — both flip state.muted and
    //     main.js syncs the AudioSys from the returned action).
    if (k === 'm' || k === '0') return dispatchButton(state, ui, { action: 'mute' });

    // --- On overlays, only a few keys work: Esc (above), S/K/U to switch. --
    if (isOverlayScreen(screen)) {
      if (k === 's' || k === 'b') return dispatchButton(state, ui, { action: 'open-shop' });
      if (k === 'k') return dispatchButton(state, ui, { action: 'open-market' });
      if (k === 'u') return dispatchButton(state, ui, { action: 'open-quests' });
      if (k === 'g') return dispatchButton(state, ui, { action: 'open-guide' });
      if (k === 'n') return doEndDay(state, ui);
      return result('none', null);
    }

    // --- Play screen keys. ---
    switch (k) {
      case '1': case 'q':
        setTool(state, ui, 'hoe');
        pushLog(state, 'Hoe equipped — till soil, clear weeds.');
        return result('tool', 'click', { tool: 'hoe' });
      case '2': case 'w':
        setTool(state, ui, 'can');
        pushLog(state, 'Watering Can equipped — water your crops!');
        return result('tool', 'click', { tool: 'can' });
      case '3': case 'e':
        setTool(state, ui, 'sickle');
        pushLog(state, 'Sickle equipped — harvest ripe crops.');
        return result('tool', 'click', { tool: 'sickle' });

      case 'tab': {
        // Tab cycles seeds; Shift+Tab goes backwards. main.js should pass
        // 'shift+tab' when shift is held, or call cycleSeed directly.
        const next = cycleSeed(state, ui, 1);
        pushLog(state, cropName(next) + ' selected.');
        return result('select-seed', 'click', { seed: next });
      }
      case 'shift+tab': {
        const prev = cycleSeed(state, ui, -1);
        pushLog(state, cropName(prev) + ' selected.');
        return result('select-seed', 'click', { seed: prev });
      }

      case 'arrowleft': case 'a': return moveHover(state, ui, 0, -1);
      case 'arrowright': case 'd': return moveHover(state, ui, 0, 1);
      case 'arrowup': return moveHover(state, ui, -1, 0);
      case 'arrowdown': return moveHover(state, ui, 1, 0);

      case ' ': case 'spacebar': case 'enter': {
        // Use the hovered plot (same rules as clicking it).
        const plot = ui.hover && ui.hover.plot != null ? ui.hover.plot : ui.gardenerPlot;
        if (plot == null) return result('none', null);
        return clickPlot(state, ui, plot);
      }

      case 's': case 'b': return dispatchButton(state, ui, { action: 'open-shop' });
      case 'k': return dispatchButton(state, ui, { action: 'open-market' });
      case 'u': return dispatchButton(state, ui, { action: 'open-quests' });
      case 'g': return dispatchButton(state, ui, { action: 'open-guide' });
      case 'n': return doEndDay(state, ui);

      // Number keys 4..9 select a seed directly (radish=4 ... sunberry=9).
      case '4': case '5': case '6': case '7': case '8': case '9': {
        const idx = Number(k) - 4;
        const seed = CROP_ORDER[idx];
        if (seed) {
          selectSeed(state, ui, seed);
          return result('select-seed', 'click', { seed });
        }
        return result('none', null);
      }

      default:
        return result('none', null);
    }
  } catch (e) {
    pushLog(state, 'Hmm, that key did not work — try clicking instead.');
    return result('error', 'error');
  }
}

// Move the hovered plot with arrow keys. Plots are laid out 8 beds x 3 cols
// (24 plots); left/right move within a bed then across beds, up/down jump
// between the two bed rows (12 plots apart). Wraps at the edges.
export function moveHover(state, ui, dRow, dCol) {
  let plot = ui.hover && ui.hover.plot != null ? ui.hover.plot : (ui.gardenerPlot != null ? ui.gardenerPlot : 1);
  const bed = Math.floor(plot / 3);
  const col = plot % 3;
  let newBed = bed;
  let newCol = col;
  if (dCol !== 0) {
    newCol = col + dCol;
    if (newCol < 0) { newCol = 2; newBed = (bed + 7) % 8; }
    if (newCol > 2) { newCol = 0; newBed = (bed + 1) % 8; }
  }
  if (dRow !== 0) {
    // Rows are beds 0-3 (top) and 4-7 (bottom): flip the row bit.
    newBed = bed < 4 ? bed + 4 : bed - 4;
  }
  const next = newBed * 3 + newCol;
  ui.hover.plot = next;
  ui.gardenerPlot = next;
  const p = (state.plots || [])[next];
  const label = p && p.cropId ? cropName(p.cropId) + (p.ready ? ' (ready!)' : '') : p && p.tilled ? 'empty tilled soil' : 'untilled soil';
  pushLog(state, 'Bed ' + (newBed + 1) + ' plot ' + (newCol + 1) + ': ' + label + '.');
  return result('hover', null, { plot: next });
}

// --- Convenience: attach listeners (optional, main.js may wire its own) ----
// attachInput(canvas, state, ui, audio) wires pointer + keyboard events on a
// canvas element and forwards results to the audio system. All listeners are
// added with { passive: true } where possible and guarded so the game works
// even if the canvas is not in a DOM (e.g. under test harnesses).
export function attachInput(canvas, state, ui, audio) {
  if (!canvas || typeof canvas.addEventListener !== 'function') return null;
  const toLogical = (e) => {
    try {
      const rect = canvas.getBoundingClientRect();
      const sx = 1280 / Math.max(1, rect.width);
      const sy = 480 / Math.max(1, rect.height);
      return { x: (e.clientX - rect.left) * sx, y: (e.clientY - rect.top) * sy };
    } catch (err) {
      return { x: e.clientX || 0, y: e.clientY || 0 };
    }
  };
  const playSfx = (res) => {
    if (audio && res && res.sfx && typeof audio.play === 'function') {
      try { audio.play(res.sfx); } catch (e) { /* audio is best-effort */ }
    }
  };
  const onMove = (e) => {
    const p = toLogical(e);
    handlePointer(state, ui, p.x, p.y, 'move');
  };
  const onDown = (e) => {
    const p = toLogical(e);
    if (audio && typeof audio.ensure === 'function') { try { audio.ensure(); } catch (err) { /* ignore */ } }
    playSfx(handlePointer(state, ui, p.x, p.y, 'down'));
  };
  const onUp = (e) => {
    const p = toLogical(e);
    playSfx(handlePointer(state, ui, p.x, p.y, 'up'));
  };
  const onKey = (e) => {
    if (e.key === 'Tab') e.preventDefault();
    const key = e.shiftKey && e.key === 'Tab' ? 'shift+tab' : e.key;
    playSfx(handleKey(state, ui, key));
  };
  canvas.addEventListener('pointermove', onMove, { passive: true });
  canvas.addEventListener('pointerdown', onDown, { passive: true });
  canvas.addEventListener('pointerup', onUp, { passive: true });
  canvas.addEventListener('pointerleave', () => { if (ui) { ui.hover.plot = null; ui.hover.button = null; } }, { passive: true });
  if (typeof window !== 'undefined' && window.addEventListener) {
    window.addEventListener('keydown', onKey);
  }
  return {
    detach() {
      canvas.removeEventListener('pointermove', onMove);
      canvas.removeEventListener('pointerdown', onDown);
      canvas.removeEventListener('pointerup', onUp);
      if (typeof window !== 'undefined' && window.removeEventListener) {
        window.removeEventListener('keydown', onKey);
      }
    },
  };
}
