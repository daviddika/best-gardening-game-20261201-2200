// Sunnybrook Garden — main.js
//
// The entry point of the game: it owns the canvas, the frame loop, the
// wiring between the player's hands and the simulation, and the two
// ways the game can run — interactive play, and the deterministic
// single-frame "shot" mode the screenshots are taken from.
//
// The game itself is split into small modules, each with one job, so
// this file stays a thin coordinator instead of a second simulation:
//
//   world.js   — the garden simulation: plots, crops, seasons, weather,
//                coins, quests, and the day-end summary. Pure logic;
//                it knows nothing about pixels or pointers.
//   render.js  — every drawing routine: the garden, the gardener, the
//                crops, the panels, the particles. It reads state and
//                paints it; it never changes state.
//   audio.js   — synthesized sound effects and music (Web Audio, no
//                audio files), behind the AudioSys class.
//   input.js   — pointer and keyboard handling: turning a click or a
//                key press into a world action, and deciding which
//                sound that action should make.
//   ui.js      — the overlay state: which panel is open, toasts, and
//                the small pieces of interface state the renderer
//                needs that are not part of the garden itself.
//   shots.js   — deterministic staging for screenshots: it drives the
//                real world functions forward to a chosen moment, so a
//                screenshot is a real garden, not a painting of one.
//
// The contract between these modules is the shape of `state` (the
// world object createWorld returns) and of `ui` (the object createUI
// returns). state.screen is the source of truth for which screen the
// player is on — 'title', 'play', 'shop', 'market' or 'summary' — and
// ui.screen mirrors it for the renderer. Nothing in this file invents
// garden facts: coins, crops, water and weather all live in world.js.
//
// Two invariants this file guards, because they are easy to break by
// accident while wiring modules together:
//   1. No network, ever: no fetch, no external URL, no cookie, no
//      service worker. The game runs from file:// or a local static
//      server with nothing but its own modules.
//   2. Shot mode must be deterministic: given the same seed, the same
//      shot name always paints the same frame. So shot mode uses no
//      Math.random and no Date.now, starts no animation loop, and
//      renders exactly one frame.
//
// The canvas is a fixed logical 1280x480 (the size the screenshots
// are taken at). Its backing store is exactly that size; CSS scales it
// down to fit the window, and pointer positions are mapped back into
// logical coordinates before they reach input.js.

import {
  CROPS,
  createWorld,
  gardenScore,
  seasonOf,
  weatherFor,
} from './world.js';
import {
  drawGame,
  updateParticles,
} from './render.js';
import { AudioSys } from './audio.js';
import { handleKey, handlePointer } from './input.js';
import { createUI } from './ui.js';
import { STAGE_NAMES, stageShot } from './shots.js';

// ---------------------------------------------------------------- constants
//
// The logical playfield. Every module agrees on these numbers: the
// canvas backing store, the layout constants in render.js, and the
// pointer mapping in this file all use 1280x480, so a screenshot, a
// click and a drawing never disagree about where a plot is.

/** Logical canvas width in pixels — the backing store and the layout grid. */
export const GAME_WIDTH = 1280;
/** Logical canvas height in pixels. */
export const GAME_HEIGHT = 480;

/** The seed used when the page is opened without a ?shot= query. */
const DEFAULT_SEED = 20261201;

/** localStorage key for the best garden score. Guarded everywhere it is used. */
const BEST_SCORE_KEY = 'sunnybrook-garden-best-score';

/** How long, in milliseconds, a screen-reader status line waits before it is refreshed. */
const STATUS_REFRESH_MS = 400;

/**
 * Sound names main.js asks the audio system to play. input.js returns
 * the same vocabulary from its handlers; keeping the list here, in one
 * place, means a renamed sound is fixed once instead of hunted down
 * across three files. These names are the ones audio.js knows —
 * 'dayEnd' is camelCase, a season change borrows the 'levelup'
 * arpeggio (there is no dedicated season sound), and a panel opening
 * is a plain 'click'. AudioSys falls back to 'click' for an unknown
 * name and never throws, so a typo here costs a missing blip, never
 * a crash.
 */
const SFX = {
  click: 'click',
  plant: 'plant',
  water: 'water',
  harvest: 'harvest',
  coin: 'coin',
  error: 'error',
  dayEnd: 'dayEnd',
  season: 'season',
  quest: 'quest',
  shop: 'click',
  pop: 'pop',
};

// ---------------------------------------------------------------- canvas
//
// One canvas, one context, created once at boot. The canvas element
// comes from index.html (#game, 1280x480); this file only takes
// ownership of it, sets its backing store to the logical size, and
// keeps the context's smoothing on so the hand-drawn art stays soft
// when the browser scales the canvas down for a small window.

const canvas = document.getElementById('game');
if (!(canvas instanceof HTMLCanvasElement)) {
  throw new Error('Sunnybrook Garden: no <canvas id="game"> found in the page.');
}
canvas.width = GAME_WIDTH;
canvas.height = GAME_HEIGHT;
const ctx = canvas.getContext('2d');
if (ctx === null) {
  throw new Error('Sunnybrook Garden: the browser gave no 2D context for the canvas.');
}
ctx.imageSmoothingEnabled = true;
ctx.imageSmoothingQuality = 'high';

/** The visually-hidden status line index.html provides for screen readers. */
const statusLine = document.getElementById('status');

// ---------------------------------------------------------------- audio
//
// One AudioSys for the whole session. Browsers refuse to start audio
// before the player has gestured, so the system is created muted and
// idle here, and only woken (ensure() + startMusic()) by the first
// pointer or key gesture — see wireGestures below. Muting is a player
// preference, not a session fact, so it is remembered in localStorage
// next to the best score and restored at boot.

const audio = new AudioSys();

/** Read a saved boolean preference, returning `fallback` when storage is unavailable or empty. */
function readSavedFlag(key, fallback) {
  try {
    const raw = window.localStorage.getItem(key);
    if (raw === null) return fallback;
    return raw === '1' || raw === 'true';
  } catch {
    // Private browsing, a blocked cookie jar, or a browser without
    // localStorage: the game must still play, just without memory.
    return fallback;
  }
}

/** Persist a boolean preference; silently ignored when storage is unavailable. */
function saveFlag(key, value) {
  try {
    window.localStorage.setItem(key, value ? '1' : '0');
  } catch {
    // Nothing to do: the preference simply does not survive reload.
  }
}

let muted = readSavedFlag('sunnybrook-garden-muted', false);
// The world owns the mute flag (state.muted is what the HUD speaker
// icon reads and what input.js toggles on 'M'), so the saved
// preference is written onto the world right after it is created
// below, and the audio system follows the world from then on — never
// the other way round.
audio.setMuted(muted);

/**
 * Sync the audio system (and the saved preference) to the world's
 * mute flag. Called after any input result whose action is 'mute' —
 * input.js already flipped state.muted; this only makes the speakers
 * and the saved preference agree with it.
 */
function applyMuteFromState() {
  muted = !!state.muted;
  audio.setMuted(muted);
  saveFlag('sunnybrook-garden-muted', muted);
}

// ---------------------------------------------------------------- world + ui
//
// The garden and the interface state. `state` is everything the
// simulation knows; `ui` is everything the overlays know. Both are
// exposed on window.__game so a playtester (or a debugging session)
// can inspect and poke them from the console without rebuilding.

const params = new URLSearchParams(window.location.search);
const shotName = params.get('shot');
const shotSeed = Number.parseInt(params.get('seed') ?? '', 10);
const seed = Number.isSafeInteger(shotSeed) ? shotSeed : DEFAULT_SEED;

// CROPS is an array of crop definitions (see crops.js, via world.js),
// so lookups by id go through this map instead of indexing the array.
const CROP_BY_ID = new Map(CROPS.map((crop) => [crop.id, crop]));

const state = createWorld(seed);
const ui = createUI();

// The saved mute preference lands on the world here, so the HUD
// speaker icon, input.js and the audio system all agree from boot.
state.muted = muted;

// The world's own screen field is the source of truth; the ui mirrors
// it so the renderer can read one object for overlay state and one for
// garden state without either module importing the other.
state.screen = 'title';
ui.screen = 'title';

window.__game = { state, ui, audio, CROPS };

// ---------------------------------------------------------------- persistence
//
// The best garden score: the highest gardenScore the player has ever
// reached in this browser. It is a vanity number — shown on the title
// screen, never spent, never required — and it is stored defensively:
// a corrupt or missing value reads as 0, and a failed write is
// ignored, because a garden that cannot remember its best score is
// still a garden.

/** The best garden score saved in this browser, or 0 when none is saved. */
function loadBestScore() {
  try {
    const raw = window.localStorage.getItem(BEST_SCORE_KEY);
    if (raw === null) return 0;
    const n = Number.parseInt(raw, 10);
    return Number.isSafeInteger(n) && n > 0 ? n : 0;
  } catch {
    return 0;
  }
}

/** Save `score` as the best score when it beats the saved one. Returns the best score after the save. */
function saveBestScore(score) {
  const best = Math.max(loadBestScore(), score);
  try {
    window.localStorage.setItem(BEST_SCORE_KEY, String(best));
  } catch {
    // A garden that cannot write its best score still keeps playing.
  }
  return best;
}

let bestScore = loadBestScore();
ui.bestScore = bestScore;

// ---------------------------------------------------------------- helpers
//
// Small shared pieces the loop, the input wiring and shot mode all
// use. None of them touches the simulation directly — they read state,
// ask world.js for facts, and hand results to the renderer or the
// status line — so the simulation stays the only place garden rules
// live.

/**
 * The season and weather the player is waking up to, as a short
 * human sentence for the status line and the title screen.
 */
function todayLine() {
  const season = seasonOf(state.day);
  // weatherFor(day) with no RNG rolls from its deterministic fallback
  // stream, so the label is the same for the same day on every run.
  const weather = weatherFor(state.day);
  const seasonName = season.name ?? `Season ${season.index + 1}`;
  const weatherLabel = weather.label ?? weather.kind ?? 'fair weather';
  return `Day ${state.day} of ${seasonName} — ${weatherLabel}. ${state.coins ?? 0} coins.`;
}

/**
 * Refresh the screen-reader status line with where the player is and
 * what the garden looks like. Called on a timer (so it does not spam
 * on every frame) and after every day ends, so a player who cannot see
 * the canvas still hears the day, the season, the coins and the tool.
 */
function refreshStatusLine() {
  if (!statusLine) return;
  const tool = state.tool ?? 'hoe';
  const seedName = state.selectedSeed ? (CROP_BY_ID.get(state.selectedSeed)?.name ?? state.selectedSeed) : 'none';
  const score = gardenScore(state);
  statusLine.textContent =
    `Sunnybrook Garden. ${todayLine()} ` +
    `Tool: ${tool}. Seed: ${seedName}. Garden score ${score}. Best ${bestScore}. ` +
    `Screen: ${state.screen}.`;
}

/**
 * Keep the title screen's best score honest: whenever the garden
 * score passes it, save the new best and mirror it onto the ui so the
 * renderer shows the new number without a reload.
 */
function refreshBestScore() {
  const score = gardenScore(state);
  if (score > bestScore) {
    bestScore = saveBestScore(score);
    ui.bestScore = bestScore;
  }
}

/**
 * Play a sound by name, never throwing: audio is a garnish, and a
 * missing sound must never break a click, a harvest, or a day end.
 */
function playSfx(name) {
  try {
    audio.play(name);
  } catch {
    // Silence is acceptable; a crash is not.
  }
}

/**
 * Map a pointer event's client coordinates into logical canvas
 * coordinates (1280x480 space), compensating for the CSS scaling
 * that shrinks the canvas on small windows. Returns null when the
 * pointer is outside the canvas — clicks on the page around the
 * canvas are not garden clicks.
 */
function toLogicalCoords(event) {
  const rect = canvas.getBoundingClientRect();
  if (rect.width === 0 || rect.height === 0) return null;
  const x = ((event.clientX - rect.left) / rect.width) * GAME_WIDTH;
  const y = ((event.clientY - rect.top) / rect.height) * GAME_HEIGHT;
  if (x < 0 || y < 0 || x > GAME_WIDTH || y > GAME_HEIGHT) return null;
  return { x, y };
}

/**
 * The day-end summary the world produced, if the player is looking at
 * one: endDay(state) returns it, and input.js stores it on
 * state.daySummary when Space ends the day. main.js reads it here to
 * decide which sound to play and what the status line should say.
 */
function daySummary() {
  return state.daySummary ?? null;
}

// ---------------------------------------------------------------- shot mode
//
// When the page is opened with ?shot=<name>&seed=<n>, the game does
// not play: it stages one deterministic moment and paints one frame.
// That is how the four screenshots are produced — by loading the page
// four times, once per shot, and photographing the canvas — so the
// frame has to be complete, static, and identical on every run with
// the same seed. The staging itself lives in shots.js; this section
// only decides whether shot mode is on, drives it, and renders the
// single frame. It deliberately does not start the animation loop,
// does not start music, and does not touch localStorage, so a
// screenshot run can never disturb a player's saved best score.
//
// A shot name that shots.js does not know is not an error worth
// crashing over: the page falls back to the title screen, paints it
// once, and stops, so the screenshot still shows the game.

/** True when the page was opened with a ?shot= query. */
const shotMode = shotName !== null && shotName !== '';

/**
 * Run one shot: stage the world, mirror the staged screen onto the
 * ui, and paint exactly one frame. Returns the staged screen name.
 */
function runShot() {
  // An unknown shot name is a typo in a ?shot= query, not a reason to
  // photograph nothing: stageShot falls back to the title screen, and
  // the warning here says so on the console.
  if (!STAGE_NAMES.includes(shotName)) {
    console.warn(`Sunnybrook Garden: unknown shot "${shotName}" — staging the title screen instead. Known shots: ${STAGE_NAMES.join(', ')}.`);
  }
  let staged = { screen: 'title' };
  try {
    staged = stageShot(shotName, state, ui) ?? { screen: 'title' };
  } catch (error) {
    // A staging failure must still leave a paintable frame: fall back
    // to the plain title screen and say so on the console, so the
    // screenshot run is visibly wrong instead of silently blank.
    console.error(`Sunnybrook Garden: shot "${shotName}" failed to stage:`, error);
    staged = { screen: 'title' };
  }
  const screen = typeof staged.screen === 'string' ? staged.screen : 'title';
  state.screen = screen;
  ui.screen = screen;
  // One frame, no loop: particles are settled to a fixed moment, the
  // garden is drawn, and the canvas is left exactly as photographed.
  // updateParticles takes the ui (which owns the particle list) and a
  // delta in seconds; zero seconds settles without moving anything.
  updateParticles(ui, 0);
  drawGame(ctx, state, ui);
  refreshStatusLine();
  return screen;
}

// ---------------------------------------------------------------- game loop
//
// The interactive loop: requestAnimationFrame, every frame, until the
// page is closed. Each frame advances the particle system and any
// time-based animation by the real elapsed time, then repaints the
// whole scene through drawGame. The simulation itself is event-driven
// (a click plants, Space ends the day), so the loop never advances the
// garden on its own — a crop grows only when the player ends the day,
// never because the tab sat open. That keeps the game fair and keeps
// the frame cost tiny: a repaint of a static garden plus a handful of
// particles.
//
// The first frame also starts the clock the loop uses, so a tab that
// was hidden for an hour does not replay an hour of animation in one
// jump: the delta is clamped, and a huge first delta is treated as a
// fresh start.

let rafId = 0;
let lastFrameAt = 0;
let statusAt = 0;
let running = false;

/** The largest frame delta, in milliseconds, the loop will honour — anything larger is a tab that was asleep. */
const MAX_FRAME_DELTA_MS = 100;

/**
 * One frame of interactive play: advance particles and animations by
 * `deltaMs`, repaint, and keep the status line and best score fresh.
 * Separated from the rAF callback so the loop stays a thin scheduler
 * and this function stays testable on its own.
 */
function frame(now) {
  const deltaMs = lastFrameAt === 0 ? 0 : Math.min(Math.max(now - lastFrameAt, 0), MAX_FRAME_DELTA_MS);
  lastFrameAt = now;

  // Screen and day changes are noticed here, before the repaint, so
  // the sound for a new day or a new panel plays on the same frame
  // the panel appears.
  noticeScreenChange();

  // Particles advance by real elapsed time (seconds, not ms — that is
  // the unit updateParticles takes), then the whole scene repaints.
  updateParticles(ui, deltaMs / 1000);
  drawGame(ctx, state, ui);

  // The status line and the best score are cheap but not free, so
  // they refresh on a slow timer rather than every frame.
  if (now - statusAt >= STATUS_REFRESH_MS) {
    statusAt = now;
    refreshBestScore();
    refreshStatusLine();
  }
}

/** The rAF callback: one frame, then schedule the next, while the game is running. */
function loop(now) {
  if (!running) return;
  frame(now);
  rafId = requestAnimationFrame(loop);
}

/** Start the interactive loop. Safe to call twice: the second call is a no-op. */
function startLoop() {
  if (running) return;
  running = true;
  lastFrameAt = 0;
  statusAt = 0;
  rafId = requestAnimationFrame(loop);
}

/** Stop the interactive loop. Used only when the page is being torn down. */
function stopLoop() {
  running = false;
  if (rafId !== 0) cancelAnimationFrame(rafId);
  rafId = 0;
}

// ---------------------------------------------------------------- screen changes
//
// The screen changes when the player opens a panel, ends a day, or
// starts from the title screen. input.js performs the change itself
// (it owns the click and the key); this section only reacts to the
// change afterwards: which sound fits, whether the day summary needs
// announcing, and whether the best score moved. main.js polls for the
// change once per frame by remembering the last screen it saw — a
// small, explicit seam between the input module and the audio module,
// instead of letting input.js import the audio system directly.

let lastScreen = state.screen;
let lastDay = state.day;
let lastSeason = null; // season name the music scale is currently set to

/**
 * Notice that the screen or the day changed since the last frame, and
 * react: play the sound that fits the new screen, announce a season
 * change, and refresh the status line at once instead of waiting for
 * its timer. Called at the top of every frame in interactive mode.
 */
function noticeScreenChange() {
  if (state.screen === lastScreen && state.day === lastDay) return;
  const previousScreen = lastScreen;
  const previousDay = lastDay;
  lastScreen = state.screen;
  lastDay = state.day;
  ui.screen = state.screen;

  if (state.day !== previousDay) {
    // A new day: the summary for the day just ended is on
    // state.daySummary. input.js already played its 'dayEnd' sound
    // when the player ended the day, so this only adds the sound
    // input.js does not know about: the season-change fanfare, when
    // the summary says the season flipped. The festival result rides
    // on the same summary (festivalUpdate.done) and gets the quest
    // fanfare.
    const summary = daySummary();
    if (summary && summary.seasonChanged) playSfx(SFX.season);
    if (summary && summary.festivalUpdate && summary.festivalUpdate.done) playSfx(SFX.quest);
    refreshBestScore();
  } else if (state.screen !== previousScreen) {
    // A panel opened or closed: a soft click for the shop and the
    // market, a pop for the summary, nothing for the title screen
    // (its music already started on the gesture that opened play).
    if (state.screen === 'shop' || state.screen === 'market') playSfx(SFX.shop);
    else if (state.screen === 'summary') playSfx(SFX.pop);
    else if (state.screen === 'play' && previousScreen === 'title') playSfx(SFX.pop);
  }
  // Season tracking (runs every frame, cheap): when the season changes,
  // swap the music scale so the tune changes colour with the garden.
  try {
    const seasonName = seasonOf(state.day).name;
    if (seasonName !== lastSeason) {
      lastSeason = seasonName;
      audio.setSeason(seasonName);
    }
  } catch (e) { /* music is best-effort; never block the frame */ }
  refreshStatusLine();
}

// ---------------------------------------------------------------- gestures + audio
//
// Browsers block audio until the player gestures, so the first click
// or key press is also the moment the game wakes its sound: ensure()
// builds the AudioContext, and startMusic() begins the gentle garden
// tune. After that first gesture the flag is set and later gestures
// do nothing extra. The wake-up is attempted, never forced: if the
// browser still refuses, the game plays on silently.

let audioAwake = false;

/** Wake the audio system on the player's first gesture; safe to call on every gesture. */
function wakeAudio() {
  if (audioAwake) return;
  audioAwake = true;
  try {
    audio.ensure();
    audio.startMusic();
  } catch {
    // The game is fully playable without sound.
    audioAwake = false;
  }
}

// ---------------------------------------------------------------- pointer input
//
// Pointer events are translated into logical canvas coordinates and
// handed to input.handlePointer, which decides what the click means:
// a plot gets the selected tool, a button opens a panel, a seed in the
// pouch gets selected. main.js only translates coordinates, keeps the
// drag state for the watering can (so one press can water a row of
// plots), and asks the audio system for the sound the handler reports.
//
// The handler's return value is the sound contract: it returns either
// a sound name (a string from the SFX vocabulary) or an object with a
// `sfx` field, or nothing when the gesture did nothing. main.js plays
// whatever it reports and ignores the rest, so input.js never needs to
// know about the audio system.

let pointerDown = false;
let lastPointer = null;

/** Play the sound an input handler reported, if it reported one. */
function playHandlerSound(result) {
  if (typeof result === 'string' && result) {
    playSfx(result);
    return;
  }
  if (result && typeof result === 'object' && typeof result.sfx === 'string' && result.sfx) {
    playSfx(result.sfx);
  }
}

/**
 * Everything main.js does with an input handler's return value, in
 * one place: play its sound, and — when the action was 'mute' —
 * sync the audio system to the world's mute flag, which input.js
 * already flipped. Called for every pointer and key result, so the
 * mute key, the HUD speaker button and the saved preference can
 * never drift apart.
 */
function handleInputResult(result) {
  playHandlerSound(result);
  if (result && typeof result === 'object' && result.action === 'mute') {
    applyMuteFromState();
  }
}

/** The pointer position to hand to the handler, or null when the pointer is off the canvas. */
function pointerPos(event) {
  return toLogicalCoords(event);
}

canvas.addEventListener('pointerdown', (event) => {
  event.preventDefault();
  wakeAudio();
  const pos = pointerPos(event);
  if (pos === null) return;
  pointerDown = true;
  lastPointer = pos;
  // Focus the canvas for keyboard play, but never scroll: the page
  // fits the viewport exactly, and a focus scroll between down and up
  // would move the canvas under the pointer and turn every click
  // into a drag (the pointer-up position would map 40px lower).
  canvas.focus({ preventScroll: true });
  // The first click on the title screen starts the game; input.js
  // owns that transition, main.js only reports its sound.
  const result = handlePointer(state, ui, pos.x, pos.y, 'down');
  handleInputResult(result);
});

canvas.addEventListener('pointermove', (event) => {
  const pos = pointerPos(event);
  if (pos === null) {
    lastPointer = null;
    return;
  }
  lastPointer = pos;
  // A 'move' only updates the hover highlight (input.js does the
  // work on 'down'/'up', and a click is a down and an up within a few
  // pixels); a drag across plots therefore highlights each plot it
  // passes, and the action happens when the pointer comes up. The
  // 'hover' kind is the same call with the pointer up.
  const result = handlePointer(state, ui, pos.x, pos.y, pointerDown ? 'move' : 'hover');
  if (pointerDown) handleInputResult(result);
});

canvas.addEventListener('pointerup', (event) => {
  pointerDown = false;
  const pos = pointerPos(event);
  if (pos === null) return;
  const result = handlePointer(state, ui, pos.x, pos.y, 'up');
  handleInputResult(result);
});

canvas.addEventListener('pointercancel', () => {
  pointerDown = false;
  lastPointer = null;
});

canvas.addEventListener('pointerleave', () => {
  pointerDown = false;
  lastPointer = null;
});

// ---------------------------------------------------------------- keyboard input
//
// Keys go to input.handleKey, which owns every shortcut (see its
// KEY_HELP and its handleKey switch — the list below mirrors it, and
// input.js is the authority when they disagree):
//   1 / Q hoe · 2 / W watering can · 3 / E sickle · Tab / Shift+Tab
//   cycle seeds · 4–9 select a seed directly · S seed shop · K market
//   · U quests · N end the day · M mute · arrows move the hovered
//   plot · Space / Enter use the hovered plot (or start the game from
//   the title screen, or continue from the day summary) · Esc closes
//   a panel.
// main.js keeps only two things for itself: suppressing the browser
// defaults for Space (page scroll) and Tab (focus move), and waking
// the audio on the first gesture. Mute needs no special case here:
// handleKey returns the action 'mute', and handleInputResult syncs
// the audio system to the world's mute flag afterwards.

window.addEventListener('keydown', (event) => {
  // Space scrolls the page and Tab moves focus; in this game both are
  // garden keys, so their defaults are suppressed whenever the game
  // is the thing being played.
  if (event.key === ' ' || event.key === 'Spacebar' || event.key === 'Tab') {
    event.preventDefault();
  }
  wakeAudio();

  // Shift+Tab cycles seeds backwards; the key alone reads as 'Tab',
  // so the shift has to be folded into the name input.js expects.
  const key = event.key === 'Tab' && event.shiftKey ? 'shift+tab' : event.key;
  const result = handleKey(state, ui, key);
  handleInputResult(result);
});

// ---------------------------------------------------------------- boot
//
// Boot order, and why it is this order:
//   1. Shot mode short-circuits everything: stage, paint once, stop.
//      No loop, no music, no listeners needed beyond the ones already
//      attached (they are harmless on a page that is photographed
//      and closed).
//   2. Interactive mode paints one frame immediately, so the title
//      screen is visible before the first animation frame, then
//      starts the loop.
//   3. The status line is refreshed once at boot so a screen reader
//      hears the game the moment the page loads.
//
// The resize listener keeps the canvas crisp if the window changes:
// the backing store is fixed at 1280x480, so there is nothing to
// resize — but the CSS width is driven by the window, and the listener
// re-paints once after a resize so a scaled canvas never shows a stale
// frame. (The canvas element's CSS in index.html already constrains it
// to the window; this is only a repaint nudge.)

function boot() {
  if (shotMode) {
    runShot();
    return;
  }
  refreshStatusLine();
  drawGame(ctx, state, ui);
  startLoop();
}

window.addEventListener('resize', () => {
  if (shotMode) return;
  drawGame(ctx, state, ui);
});

// Tear down cleanly when the page goes away: stop the loop and the
// music so nothing keeps running after the tab closes.
window.addEventListener('pagehide', () => {
  stopLoop();
  try {
    audio.stopMusic();
  } catch {
    // Nothing to stop.
  }
});

// Everything this file needs is imported at the top and used above:
// createWorld, gardenScore, seasonOf, weatherFor and CROPS from the
// world; drawGame and updateParticles from the renderer; AudioSys;
// handleKey and handlePointer from input; createUI and toast from ui;
// STAGE_NAMES and stageShot from shots. The world is also reachable
// from the console as window.__game (state, ui, audio, CROPS), which
// is how a playtester inspects a live garden without rebuilding.

boot();
