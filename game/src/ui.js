// ============================================================================
// Sunnybrook Garden — ui.js  (Builder B: UI overlays / buttons / toasts)
// ----------------------------------------------------------------------------
// Owns the transient UI state (hover, toasts, particles, animation clock)
// and builds every button list from LAYOUT so input.js hit-tests exactly
// the rects render.js draws. All overlays are canvas-drawn (see render.js);
// this file only computes geometry + screen transitions + toast text.
//
// Screen flow: 'title' -> 'play' -> 'shop' | 'market' | 'quests' | 'summary'
// -> back to 'play'. openScreen/closeScreen keep ui.screen and ui.overlay
// in sync; input.js mirrors the screen into state.screen.
// ============================================================================

import { LAYOUT, CROP_ORDER, cropDef, cropName, inRect, plotRect, bedRect } from './render.js';

// --- UI state ---------------------------------------------------------------
// createUI() -> the one ui object main.js creates once and passes to every
// drawGame / handlePointer / handleKey call. Particles live here (never in
// world state); `time` is the animation clock in seconds.
export function createUI() {
  return {
    screen: 'title',        // mirrors state.screen
    overlay: null,          // 'shop' | 'market' | 'quests' | 'summary' | null
    hover: { plot: null, button: null, x: -1, y: -1 },
    selectedSeed: 'radish',
    gardenerPlot: 1,        // plot index the gardener stands beside
    particles: [],          // {kind,x,y,vx,vy,life,maxLife,size,rot,vr}
    toast: null,            // {msg, until} — until is ui.time seconds
    toastQueue: [],
    time: 0,                // animation clock, advanced by drawGame
    lastAction: null,       // last {action, sfx} returned by input.js
    shopTab: 'seeds',
    marketTab: 'sell',
    mutedFlash: 0,          // timestamp of last mute toggle (for HUD flash)
    titlePulse: 0,
    _dragPlot: null,        // last plot a held-pointer drag acted on
    bestScore: 0,           // mirrored by main.js (refreshBestScore)
  };
}

// --- Screen transitions -----------------------------------------------------
export const SCREENS = ['title', 'play', 'shop', 'market', 'quests', 'summary', 'guide'];

export function openScreen(ui, name) {
  if (!ui) return;
  if (SCREENS.indexOf(name) < 0) name = 'play';
  ui.screen = name;
  ui.overlay = (name === 'shop' || name === 'market' || name === 'quests' || name === 'summary' || name === 'guide') ? name : null;
  ui.hover.button = null;
  if (name === 'title') ui.overlay = null;
  return ui.screen;
}

export function closeScreen(ui) {
  if (!ui) return 'play';
  // Closing any overlay returns to play; closing play goes nowhere.
  if (ui.screen === 'title') return 'title';
  ui.screen = 'play';
  ui.overlay = null;
  ui.hover.button = null;
  return 'play';
}

export function isOverlayScreen(name) {
  return name === 'shop' || name === 'market' || name === 'quests' || name === 'summary' || name === 'guide';
}

// --- Toasts -----------------------------------------------------------------
// toast(ui, msg, seconds?) — shows a floating message above the garden.
// Queued toasts play in order; drawToasts (render.js) paints the current one.
export function toast(ui, msg, seconds) {
  if (!ui || !msg) return;
  const dur = seconds || 2.2;
  const now = ui.time || 0;
  // Expire a stale current toast first (and promote the queued next one)
  // so a new toast is never silently queued behind a dead one.
  if (ui.toast && ui.toast.msg && now >= (ui.toast.until || 0)) {
    ui.toast = null;
    if (ui.toastQueue.length) {
      const next = ui.toastQueue.shift();
      ui.toast = { msg: next.msg, until: now + next.dur };
    }
  }
  if (ui.toast && ui.toast.msg && now < (ui.toast.until || 0)) {
    ui.toastQueue.push({ msg: String(msg), dur });
    return;
  }
  ui.toast = { msg: String(msg), until: now + dur };
}

// Advance the toast queue; called by drawGame-adjacent tick in main.js or
// lazily from drawToasts. Kept here so the queue logic lives in one place.
export function tickToasts(ui) {
  if (!ui) return;
  const now = ui.time || 0;
  if (ui.toast && now >= (ui.toast.until || 0)) {
    ui.toast = null;
    if (ui.toastQueue.length) {
      const next = ui.toastQueue.shift();
      ui.toast = { msg: next.msg, until: now + next.dur };
    }
  }
}

// --- Button list builders ---------------------------------------------------
// Every builder returns [{id, label, rect, action, data}] where `action` is
// the semantic action input.js dispatches on. Rects come from LAYOUT — the
// same geometry render.js paints — so a drawn button is clickable exactly
// where it looks clickable. Buttons are rebuilt every pointer event (cheap)
// so prices/affordability are always current.

// Right-panel buttons (visible on play/shop/market/quests/summary).
export function panelButtons(state, ui) {
  const L = LAYOUT;
  const out = [];
  // Tool buttons.
  const toolDefs = [
    { id: 'hoe', label: 'Hoe' },
    { id: 'can', label: 'Watering Can' },
    { id: 'sickle', label: 'Sickle' },
  ];
  for (let i = 0; i < 3; i++) {
    out.push({ id: 'tool-' + toolDefs[i].id, label: toolDefs[i].label, rect: L.tools[i], action: 'tool', data: toolDefs[i].id });
  }
  // Seed rows (click to select a seed for planting).
  for (let i = 0; i < CROP_ORDER.length; i++) {
    const id = CROP_ORDER[i];
    out.push({ id: 'seed-' + id, label: cropName(id) + ' seed', rect: L.seeds[i], action: 'select-seed', data: id });
  }
  // Harvest rows (click to open the Market focused on that crop).
  for (let i = 0; i < CROP_ORDER.length; i++) {
    const id = CROP_ORDER[i];
    out.push({ id: 'harvest-' + id, label: cropName(id) + ' harvest', rect: L.harvest[i], action: 'open-market', data: id });
  }
  // Panel action buttons.
  out.push({ id: 'shop', label: 'Shop', rect: L.shopBtn, action: 'open-shop' });
  out.push({ id: 'market', label: 'Market', rect: L.marketBtn, action: 'open-market' });
  out.push({ id: 'quests', label: 'Quests', rect: L.questsBtn, action: 'open-quests' });
  out.push({ id: 'endday', label: 'End Day', rect: L.endDayBtn, action: 'end-day' });
  return out;
}

// HUD buttons (mute toggle; calendar is display-only).
export function hudButtons(state, ui) {
  return [
    { id: 'mute', label: state && state.muted ? 'Unmute' : 'Mute', rect: LAYOUT.muteBtn, action: 'mute' },
  ];
}

// Shop overlay: buy 1 / buy 5 per crop + close button.
export function shopButtons(state, ui) {
  const out = [{ id: 'close', label: 'Close', rect: LAYOUT.overlayCloseBtn || { x: 0, y: 0, w: 0, h: 0 }, action: 'close' }];
  for (const id of CROP_ORDER) {
    const b1 = LAYOUT['shopBuy1_' + id];
    const b5 = LAYOUT['shopBuy5_' + id];
    if (b1) out.push({ id: 'buy1-' + id, label: 'Buy 1 ' + cropName(id), rect: b1, action: 'buy-seeds', data: { crop: id, qty: 1 } });
    if (b5) out.push({ id: 'buy5-' + id, label: 'Buy 5 ' + cropName(id), rect: b5, action: 'buy-seeds', data: { crop: id, qty: 5 } });
  }
  return out;
}

// Market overlay: sell one crop row + Sell All + close.
export function marketButtons(state, ui) {
  const out = [{ id: 'close', label: 'Close', rect: LAYOUT.overlayCloseBtn || { x: 0, y: 0, w: 0, h: 0 }, action: 'close' }];
  for (const id of CROP_ORDER) {
    const sb = LAYOUT['marketSell_' + id];
    if (sb) out.push({ id: 'sell-' + id, label: 'Sell ' + cropName(id), rect: sb, action: 'sell', data: { crop: id } });
  }
  if (LAYOUT.marketSellAllBtn) {
    out.push({ id: 'sell-all', label: 'Sell All', rect: LAYOUT.marketSellAllBtn, action: 'sell-all' });
  }
  return out;
}

// Quests overlay: one Claim button per quest card + close + Guide button.
export function questButtons(state, ui) {
  const out = [{ id: 'close', label: 'Close', rect: LAYOUT.overlayCloseBtn || { x: 0, y: 0, w: 0, h: 0 }, action: 'close' }];
  const quests = (state && state.quests) || [];
  for (let i = 0; i < Math.min(4, quests.length); i++) {
    const q = quests[i];
    const cb = LAYOUT['questClaim_' + (q.id || i)];
    if (cb) out.push({ id: 'claim-' + (q.id || i), label: 'Claim quest', rect: cb, action: 'claim-quest', data: { questId: q.id, index: i } });
  }
  if (LAYOUT.questGuideBtn) {
    out.push({ id: 'open-guide', label: 'Open Guide', rect: LAYOUT.questGuideBtn, action: 'open-guide' });
  }
  return out;
}

// Guide (Almanac) overlay: close + the two tabs + the four season chips.
// Rects are recorded by drawGuide (almanac.js) into LAYOUT during render.
export function guideButtons(state, ui) {
  const out = [{ id: 'close', label: 'Close', rect: LAYOUT.overlayCloseBtn || { x: 0, y: 0, w: 0, h: 0 }, action: 'close' }];
  if (LAYOUT.guideTabCrops) {
    out.push({ id: 'tab-crops', label: 'Crops tab', rect: LAYOUT.guideTabCrops, action: 'guide-tab', data: { tab: 'crops' } });
  }
  if (LAYOUT.guideTabSeasons) {
    out.push({ id: 'tab-seasons', label: 'Seasons tab', rect: LAYOUT.guideTabSeasons, action: 'guide-tab', data: { tab: 'seasons' } });
  }
  if (LAYOUT.guideTabStats) {
    out.push({ id: 'tab-stats', label: 'Stats tab', rect: LAYOUT.guideTabStats, action: 'guide-tab', data: { tab: 'stats' } });
  }
  for (const name of ['Spring', 'Summer', 'Autumn', 'Winter']) {
    const r = LAYOUT['guideSeason_' + name];
    if (r) out.push({ id: 'season-' + name, label: name + ' guide', rect: r, action: 'guide-season', data: { season: name } });
  }
  return out;
}

// Summary overlay: Continue button + close (same action).
export function summaryButtons(state, ui) {
  const out = [{ id: 'close', label: 'Close', rect: LAYOUT.overlayCloseBtn || { x: 0, y: 0, w: 0, h: 0 }, action: 'close' }];
  if (LAYOUT.summaryContinueBtn) {
    out.push({ id: 'continue', label: 'Continue', rect: LAYOUT.summaryContinueBtn, action: 'continue' });
  }
  return out;
}

// Title screen: the big start button.
export function titleButtons(state, ui) {
  const out = [];
  if (LAYOUT.titleStartBtn) {
    out.push({ id: 'start', label: 'Start game', rect: LAYOUT.titleStartBtn, action: 'start' });
  }
  return out;
}

// All buttons active on the current screen, in hit-test priority order:
// overlay buttons first (they sit on top), then HUD, then panel.
export function allButtons(state, ui) {
  const screen = (state && state.screen) || (ui && ui.screen) || 'title';
  let out = [];
  if (screen === 'title') out = out.concat(titleButtons(state, ui));
  else if (screen === 'shop') out = out.concat(shopButtons(state, ui));
  else if (screen === 'market') out = out.concat(marketButtons(state, ui));
  else if (screen === 'quests') out = out.concat(questButtons(state, ui));
  else if (screen === 'summary') out = out.concat(summaryButtons(state, ui));
  else if (screen === 'guide') out = out.concat(guideButtons(state, ui));
  // HUD + panel stay clickable on every non-title screen.
  if (screen !== 'title') {
    out = out.concat(hudButtons(state, ui));
    out = out.concat(panelButtons(state, ui));
  }
  return out;
}

// Hit-test a point against the current screen's buttons. Returns the button
// object or null. Overlay buttons win over panel buttons at the same point.
export function hitButton(state, ui, x, y) {
  const list = allButtons(state, ui);
  for (const b of list) {
    if (b && b.rect && inRect(x, y, b.rect)) return b;
  }
  return null;
}

// --- Plot hit-testing -------------------------------------------------------
// hitPlot(x, y) -> plot index 0..23 or null. Uses the same plotRect geometry
// render.js draws, so the highlight ring and the click target agree.
export function hitPlot(x, y) {
  for (let bed = 0; bed < 8; bed++) {
    for (let col = 0; col < 3; col++) {
      const r = plotRect(bed, col);
      if (inRect(x, y, r)) return bed * 3 + col;
    }
  }
  return null;
}

// hitBed(x, y) -> bed index 0..7 or null (for bed-level hover effects).
export function hitBed(x, y) {
  for (let bed = 0; bed < 8; bed++) {
    if (inRect(x, y, bedRect(bed))) return bed;
  }
  return null;
}

// --- Hover bookkeeping ------------------------------------------------------
// updateHover(ui, x, y, state) — refreshes ui.hover from a pointer position.
// Returns {plot, button} for convenience.
export function updateHover(ui, x, y, state) {
  if (!ui) return { plot: null, button: null };
  ui.hover.x = x;
  ui.hover.y = y;
  const plot = hitPlot(x, y);
  ui.hover.plot = plot;
  if (plot != null) ui.gardenerPlot = plot;
  const btn = hitButton(state, ui, x, y);
  ui.hover.button = btn ? btn.id : null;
  return { plot, button: ui.hover.button };
}

// --- Small UI helpers -------------------------------------------------------
// Seed selector helpers used by input.js keyboard handling.
export function cycleSeed(state, ui, dir) {
  const order = CROP_ORDER;
  const cur = (state && state.selectedSeed) || (ui && ui.selectedSeed) || 'radish';
  let idx = order.indexOf(cur);
  if (idx < 0) idx = 0;
  idx = (idx + (dir || 1) + order.length) % order.length;
  const next = order[idx];
  if (ui) ui.selectedSeed = next;
  if (state) state.selectedSeed = next;
  return next;
}

// Affordability / availability summaries for the shop & market (used by
// render.js overlays and by input.js to pick the right error toast).
export function shopAffordability(state) {
  const out = {};
  for (const id of CROP_ORDER) {
    const def = cropDef(id);
    const cost = (def.seedCost != null ? def.seedCost : def.seed) || 0;
    out[id] = {
      cost1: cost,
      cost5: cost * 5,
      can1: (state.coins || 0) >= cost,
      can5: (state.coins || 0) >= cost * 5,
      owned: ((state.seeds || {})[id]) || 0,
    };
  }
  return out;
}

export function marketTotals(state) {
  let total = 0;
  const rows = {};
  for (const id of CROP_ORDER) {
    const def = cropDef(id);
    const qty = ((state.harvest || {})[id]) || 0;
    const price = ((state.prices || {})[id] != null) ? state.prices[id] : def.sell;
    rows[id] = { qty, price, worth: qty * price };
    total += qty * price;
  }
  return { rows, total };
}

export function questProgress(state) {
  const quests = (state && state.quests) || [];
  return quests.map((q, i) => ({
    index: i,
    id: q.id,
    text: q.text,
    have: q.have || 0,
    need: q.need || 1,
    reward: q.reward || 0,
    done: !!q.done,         // progress complete
    claimed: !!q.claimed,   // reward paid out (different from done!)
    complete: (q.have || 0) >= (q.need || 1),
  }));
}

// Toast text helpers — one place for the game's microcopy.
export const HINTS = {
  needTilled: 'Till the soil with the Hoe first! (press 1)',
  needSeed: 'Pick a seed from the Seeds panel first.',
  noSeedsLeft: 'Out of that seed — buy more in the Shop (S).',
  needWater: 'This crop is thirsty — water it with the Can (2).',
  notReady: 'Not ready yet — keep watering and wait for tomorrow.',
  needHoe: 'Use the Hoe to clear weeds and pests.',
  pestCleared: 'Pests cleared!',
  weedCleared: 'Weeds cleared!',
  planted: 'Planted!',
  watered: 'Watered! 💧',
  harvested: 'Harvested!',
  sold: 'Sold!',
  bought: 'Seeds bought!',
  notEnoughCoins: 'Not enough coins!',
  questClaimed: 'Quest complete! Reward claimed.',
  questNotReady: 'Quest not finished yet.',
  dayEnded: 'Day complete — see how your garden did!',
};

// drawToasts is implemented in render.js (it needs canvas helpers); re-export
// it from here so main.js can import everything UI from one module.
export { drawToasts } from './render.js';

// --- Festival, plot descriptions, screen titles -----------------------------
// Festival progress for the status line / summary: the Summer Festival is
// judged at the end of Summer (state.festival: {target, earned, done,
// claimed, missed}).
export function festivalProgress(state) {
  const f = (state && state.festival) || null;
  if (!f) return null;
  return {
    earned: f.earned || 0,
    target: f.target || 0,
    done: !!f.done,
    claimed: !!f.claimed,
    missed: !!f.missed,
    pct: f.target > 0 ? Math.min(1, (f.earned || 0) / f.target) : 0,
    remaining: Math.max(0, (f.target || 0) - (f.earned || 0)),
  };
}

// Human-readable one-line description of a plot, for the hover hint and
// for main.js's screen-reader status line. Never throws on a bad index.
export function describePlot(state, plotIdx) {
  const plots = (state && state.plots) || [];
  const p = plots[plotIdx];
  if (!p) return 'No plot there.';
  const bed = Math.floor(plotIdx / 3) + 1;
  const col = (plotIdx % 3) + 1;
  if (!p.tilled) return 'Bed ' + bed + ' plot ' + col + ': untilled soil. Hoe it first (key 1).';
  if (!p.cropId) return 'Bed ' + bed + ' plot ' + col + ': empty tilled soil. Plant ' + cropName((state && state.selectedSeed) || 'radish') + ' here.';
  const bits = ['Bed ' + bed + ' plot ' + col + ': ' + cropName(p.cropId)];
  bits.push('stage ' + (p.stage || 0) + ' of 3');
  if (p.ready) bits.push('READY to harvest!');
  else bits.push(Math.round((p.growth || 0) * 100) + '% grown');
  bits.push('water ' + (p.water || 0));
  if (p.weed) bits.push('WEEDY — clear with the sickle');
  if (p.pest) bits.push('PESTS — clear with the sickle');
  if (p.wilted) bits.push('wilted');
  return bits.join(', ') + '.';
}

// Tooltip data for a seed row (render.js draws the card; this builds it).
export function seedTooltipData(state, cropId) {
  const def = cropDef(cropId);
  return {
    id: cropId,
    name: def.name,
    short: def.short || def.name,
    days: def.days,
    seasons: def.seasons || [],
    yield: def.yield,
    sell: def.sell,
    seedCost: (def.seedCost != null ? def.seedCost : def.seed) || 0,
    owned: ((state && state.seeds && state.seeds[cropId]) || 0),
    price: ((state && state.prices && state.prices[cropId] != null) ? state.prices[cropId] : def.sell),
    blurb: def.blurb || '',
    tip: def.tip || '',
    perennial: !!def.perennial,
  };
}

// Display title for a screen (used by overlays and the status line).
export function screenTitle(screen) {
  switch (screen) {
    case 'title': return 'Sunnybrook Garden';
    case 'play': return 'Your Garden';
    case 'shop': return 'Seed Shop';
    case 'market': return 'Market';
    case 'quests': return 'Quests';
    case 'summary': return 'Day Complete';
    default: return 'Sunnybrook Garden';
  }
}

// Keyboard shortcut reference, shared with input.js's KEY_HELP so the
// title screen and any help text can list the same keys.
export const SHORTCUTS = [
  { keys: '1 / 2 / 3  (or Q / W / E)', action: 'Hoe / Watering Can / Sickle' },
  { keys: 'Tab / Shift+Tab', action: 'Cycle seed to plant' },
  { keys: '4 – 9', action: 'Select a seed directly' },
  { keys: 'Arrow keys', action: 'Move between plots' },
  { keys: 'Space / Enter', action: 'Start · use plot · continue' },
  { keys: 'S / K / U', action: 'Shop / Market / Quests' },
  { keys: 'N', action: 'End Day' },
  { keys: 'M  (or 0)', action: 'Mute / unmute' },
  { keys: 'Esc', action: 'Close panel' },
];
