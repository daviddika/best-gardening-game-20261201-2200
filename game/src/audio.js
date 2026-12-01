// ============================================================================
// Sunnybrook Garden — audio.js  (Builder B: WebAudio SFX + generative music)
// ----------------------------------------------------------------------------
// Everything is synthesized with oscillators and filtered noise — no audio
// files, no network, no assets. The game works perfectly with audio
// unavailable: every public method is wrapped in try/catch and no-ops when
// there is no AudioContext (headless runs, autoplay-blocked browsers, tests).
//
//   new AudioSys()            — creates nothing until ensure() is called
//   ensure()                  — create/resume the AudioContext (call from a
//                               user gesture: pointerdown / keydown)
//   setMuted(m) / toggleMuted — mute flag; also suspends music scheduling
//   play(name)                — one-shot SFX; see SFX table below
//   startMusic() / stopMusic() — gentle generative music: soft pentatonic
//                               plucks over a slow pad + a low bass root,
//                               scheduled with a lookahead timer, low volume
//
// SFX table (all synthesized):
//   plant    soft soil thump + rising sprout blip
//   water    filtered noise "shhh" + droplet plinks
//   harvest  happy two-note pop + leaf rustle
//   coin     bright two-tone "ka-ching" (E6 -> B6)
//   click    short UI tick
//   error    low dull buzz (wrong action)
//   dayEnd   sleepy descending lullaby phrase
//   quest    little fanfare arpeggio
//   levelup  rising major arpeggio + shimmer
//   pest     squeaky descending chirp
// Unknown names fall back to 'click' and never throw.
// ============================================================================

// --- Music theory -----------------------------------------------------------
// C major pentatonic (C D E G A) across two octaves — nothing can sound
// wrong over the pad, which is why generative plucks stay pleasant forever.
export const PENTA = [261.63, 293.66, 329.63, 392.0, 440.0, 523.25, 587.33, 659.25, 783.99, 880.0];
// Seasonal scales — the generative melody changes colour with the season:
// Spring in C major pentatonic, Summer brighter in G major, Autumn in
// A minor, Winter softer and lower in D minor. The pad chords stay on
// PAD_CHORDS (all four scales are consonant over them).
export const SEASON_SCALES = {
  Spring: [261.63, 293.66, 329.63, 392.0, 440.0, 523.25, 587.33, 659.25, 783.99, 880.0],
  Summer: [196.0, 220.0, 246.94, 293.66, 329.63, 392.0, 440.0, 493.88, 587.33, 659.25],
  Autumn: [220.0, 261.63, 293.66, 329.63, 392.0, 440.0, 523.25, 587.33, 659.25, 783.99],
  Winter: [146.83, 174.61, 196.0, 220.0, 261.63, 293.66, 349.23, 392.0, 440.0, 523.25],
};
export const PAD_CHORDS = [
  [130.81, 164.81, 196.0, 261.63],   // C major
  [146.83, 174.61, 220.0, 293.66],   // D minor
  [164.81, 196.0, 246.94, 329.63],   // E minor
  [174.61, 220.0, 261.63, 349.23],   // F major
  [196.0, 246.94, 293.66, 392.0],    // G major
  [220.0, 261.63, 329.63, 440.0],    // A minor
];
export const BASS_ROOTS = [65.41, 73.42, 82.41, 87.31, 98.0, 110.0]; // C2..A2

export class AudioSys {
  constructor() {
    this.ctx = null;           // AudioContext, created lazily by ensure()
    this.master = null;        // master gain (0.9)
    this.musicGain = null;     // music bus gain (0.16 — quiet under SFX)
    this.sfxGain = null;       // SFX bus gain (0.5)
    this.muted = false;
    this.musicOn = false;
    this.scale = PENTA; // current melody scale (setSeason swaps it)
    this.musicTimer = null;    // lookahead scheduler interval id
    this.nextNoteTime = 0;     // scheduler clock (ctx.currentTime based)
    this.bar = 0;              // current chord/bar index
    this.step = 0;             // 8th-note step inside the bar
    this.padNodes = null;      // current pad oscillators (for crossfade)
    this.noiseBuf = null;      // shared white-noise buffer
    this._started = false;
  }

  // --- Lifecycle ------------------------------------------------------------
  // Create (or resume) the AudioContext. Safe to call repeatedly and from
  // any gesture handler; does nothing when WebAudio is unavailable.
  ensure() {
    try {
      if (!this.ctx) {
        const AC = (typeof window !== 'undefined' && (window.AudioContext || window.webkitAudioContext)) ||
          (typeof globalThis !== 'undefined' && (globalThis.AudioContext || globalThis.webkitAudioContext));
        if (!AC) return false;
        this.ctx = new AC();
        this.master = this.ctx.createGain();
        this.master.gain.value = this.muted ? 0 : 0.9;
        this.master.connect(this.ctx.destination);
        this.musicGain = this.ctx.createGain();
        this.musicGain.gain.value = 0.16;
        this.musicGain.connect(this.master);
        this.sfxGain = this.ctx.createGain();
        this.sfxGain.gain.value = 0.5;
        this.sfxGain.connect(this.master);
        // Shared 1s white-noise buffer for water / rustle sounds.
        const len = this.ctx.sampleRate;
        this.noiseBuf = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
        const data = this.noiseBuf.getChannelData(0);
        for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
      }
      if (this.ctx.state === 'suspended') {
        const p = this.ctx.resume();
        if (p && typeof p.catch === 'function') p.catch(() => { /* autoplay blocked; retry on next gesture */ });
      }
      return this.ctx.state === 'running';
    } catch (e) {
      this.ctx = null;
      return false;
    }
  }

  get ready() {
    try { return !!this.ctx && this.ctx.state === 'running'; } catch (e) { return false; }
  }

  setMuted(m) {
    this.muted = !!m;
    try {
      if (this.master && this.ctx) {
        this.master.gain.setTargetAtTime(this.muted ? 0 : 0.9, this.ctx.currentTime, 0.05);
      }
    } catch (e) { /* ignore */ }
    return this.muted;
  }

  toggleMuted() {
    return this.setMuted(!this.muted);
  }

  // setSeason(name) — swaps the melody scale for the season (Spring /
  // Summer / Autumn / Winter). Unknown names keep the current scale.
  // Takes effect on the next scheduled note; the melody index is clamped
  // into the new scale so the random walk never jumps out of range.
  setSeason(name) {
    try {
      const scale = SEASON_SCALES[name];
      if (!scale) return this.scale;
      this.scale = scale;
      if (this._melodyIdx != null) {
        this._melodyIdx = Math.max(0, Math.min(scale.length - 1, this._melodyIdx));
      }
      return this.scale;
    } catch (e) {
      return this.scale;
    }
  }

  // Music bus volume (0..1). The default 0.16 keeps the tune under SFX.
  setMusicVolume(v) {
    try {
      const vol = Math.max(0, Math.min(1, v == null ? 0.16 : v));
      if (this.musicGain && this.ctx) {
        this.musicGain.gain.setTargetAtTime(vol, this.ctx.currentTime, 0.1);
      }
      return vol;
    } catch (e) {
      return 0.16;
    }
  }

  // --- Primitive synth helpers (all guarded) --------------------------------
  // tone({freq, freqEnd, type, dur, vol, at, bus, attack}) — one oscillator
  // with an exponential decay envelope. `at` is an absolute ctx time.
  tone(opts) {
    try {
      if (!this.ready) return null;
      const o = opts || {};
      const t0 = o.at != null ? o.at : this.ctx.currentTime;
      const osc = this.ctx.createOscillator();
      osc.type = o.type || 'sine';
      osc.frequency.setValueAtTime(Math.max(20, o.freq || 440), t0);
      if (o.freqEnd) osc.frequency.exponentialRampToValueAtTime(Math.max(20, o.freqEnd), t0 + (o.dur || 0.2));
      const g = this.ctx.createGain();
      const vol = o.vol != null ? o.vol : 0.3;
      const attack = o.attack != null ? o.attack : 0.005;
      g.gain.setValueAtTime(0.0001, t0);
      g.gain.exponentialRampToValueAtTime(Math.max(0.0002, vol), t0 + attack);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + (o.dur || 0.2));
      osc.connect(g);
      g.connect(o.bus || this.sfxGain);
      osc.start(t0);
      osc.stop(t0 + (o.dur || 0.2) + 0.05);
      return osc;
    } catch (e) {
      return null;
    }
  }

  // noise({dur, vol, at, bus, filterFreq, filterType, q}) — filtered noise
  // burst, e.g. water "shhh", leaf rustle, coin shimmer.
  noise(opts) {
    try {
      if (!this.ready || !this.noiseBuf) return null;
      const o = opts || {};
      const t0 = o.at != null ? o.at : this.ctx.currentTime;
      const src = this.ctx.createBufferSource();
      src.buffer = this.noiseBuf;
      src.loop = true;
      const filt = this.ctx.createBiquadFilter();
      filt.type = o.filterType || 'bandpass';
      filt.frequency.value = o.filterFreq || 1200;
      filt.Q.value = o.q != null ? o.q : 0.8;
      const g = this.ctx.createGain();
      const vol = o.vol != null ? o.vol : 0.25;
      g.gain.setValueAtTime(0.0001, t0);
      g.gain.exponentialRampToValueAtTime(Math.max(0.0002, vol), t0 + 0.01);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + (o.dur || 0.3));
      src.connect(filt);
      filt.connect(g);
      g.connect(o.bus || this.sfxGain);
      src.start(t0);
      src.stop(t0 + (o.dur || 0.3) + 0.05);
      return src;
    } catch (e) {
      return null;
    }
  }

  // pluck(freq, at, vol) — a soft triangle "guitar pluck" for music + SFX.
  pluck(freq, at, vol) {
    this.tone({ freq, type: 'triangle', dur: 0.5, vol: vol != null ? vol : 0.22, at, bus: this.musicGain, attack: 0.004 });
    this.tone({ freq: freq * 2, type: 'sine', dur: 0.25, vol: (vol != null ? vol : 0.22) * 0.25, at, bus: this.musicGain, attack: 0.004 });
  }

  // chirp(at) — a tiny birdsong phrase: three quick descending sine
  // blips around 2.4–3.2 kHz, very quiet. The music scheduler fires one
  // every few bars so the garden feels alive without a looped sample.
  chirp(at) {
    try {
      if (!this.ready) return;
      const t0 = at != null ? at : this.ctx.currentTime;
      const base = 2400 + Math.random() * 800;
      for (let i = 0; i < 3; i++) {
        this.tone({ freq: base - i * 220, freqEnd: base - i * 220 - 180, type: 'sine', dur: 0.07, vol: 0.05, at: t0 + i * 0.09, bus: this.musicGain });
      }
    } catch (e) { /* ignore */ }
  }

  // --- SFX ------------------------------------------------------------------
  // play(name) — one-shot effect. Unknown names fall back to 'click'.
  // Safe to call before ensure(): it simply does nothing until audio exists.
  play(name) {
    try {
      if (!this.ready) return false;
      const n = String(name || 'click');
      const now = this.ctx.currentTime;
      switch (n) {
        case 'plant': {
          // Soil thump (low sine drop) + rising sprout blip.
          this.tone({ freq: 180, freqEnd: 70, type: 'sine', dur: 0.14, vol: 0.5 });
          this.noise({ dur: 0.08, vol: 0.12, filterFreq: 500, filterType: 'lowpass' });
          this.tone({ freq: 420, freqEnd: 660, type: 'sine', dur: 0.16, vol: 0.2, at: now + 0.07 });
          break;
        }
        case 'water': {
          // Filtered noise "shhh" + three droplet plinks, high to low.
          this.noise({ dur: 0.45, vol: 0.28, filterFreq: 2400, filterType: 'highpass' });
          this.tone({ freq: 880, freqEnd: 620, type: 'sine', dur: 0.1, vol: 0.16, at: now + 0.05 });
          this.tone({ freq: 740, freqEnd: 520, type: 'sine', dur: 0.1, vol: 0.16, at: now + 0.16 });
          this.tone({ freq: 660, freqEnd: 470, type: 'sine', dur: 0.12, vol: 0.16, at: now + 0.28 });
          break;
        }
        case 'harvest': {
          // Happy two-note pop + leaf rustle.
          this.tone({ freq: 520, freqEnd: 780, type: 'triangle', dur: 0.12, vol: 0.3 });
          this.tone({ freq: 780, freqEnd: 1040, type: 'triangle', dur: 0.14, vol: 0.28, at: now + 0.09 });
          this.noise({ dur: 0.12, vol: 0.14, filterFreq: 3000, filterType: 'bandpass', at: now + 0.02 });
          break;
        }
        case 'coin': {
          // Bright "ka-ching": E6 then B6, with a metallic shimmer.
          this.tone({ freq: 1318.5, type: 'sine', dur: 0.1, vol: 0.3 });
          this.tone({ freq: 1975.5, type: 'sine', dur: 0.28, vol: 0.3, at: now + 0.08 });
          this.tone({ freq: 2637, type: 'sine', dur: 0.18, vol: 0.1, at: now + 0.08 });
          break;
        }
        case 'click': {
          this.tone({ freq: 700, freqEnd: 900, type: 'triangle', dur: 0.06, vol: 0.18 });
          break;
        }
        case 'error': {
          // Low dull buzz — a gentle "nope", not harsh.
          this.tone({ freq: 160, freqEnd: 110, type: 'square', dur: 0.16, vol: 0.12 });
          this.tone({ freq: 110, freqEnd: 90, type: 'square', dur: 0.18, vol: 0.1, at: now + 0.05 });
          break;
        }
        case 'dayEnd': {
          // Sleepy descending lullaby: G4 E4 C4, soft and slow.
          const seq = [392.0, 329.63, 261.63];
          seq.forEach((f, i) => {
            this.tone({ freq: f, type: 'sine', dur: 0.5, vol: 0.24, at: now + i * 0.22 });
            this.tone({ freq: f / 2, type: 'sine', dur: 0.5, vol: 0.1, at: now + i * 0.22 });
          });
          break;
        }
        case 'quest': {
          // Little fanfare: C E G C' arpeggio, bright triangles.
          const seq = [523.25, 659.25, 783.99, 1046.5];
          seq.forEach((f, i) => {
            this.tone({ freq: f, type: 'triangle', dur: 0.18, vol: 0.26, at: now + i * 0.09 });
          });
          this.noise({ dur: 0.3, vol: 0.05, filterFreq: 6000, filterType: 'highpass', at: now + 0.3 });
          break;
        }
        case 'levelup': {
          // Rising major arpeggio + shimmer: C D E G A C'.
          const seq = [261.63, 293.66, 329.63, 392.0, 440.0, 523.25];
          seq.forEach((f, i) => {
            this.tone({ freq: f, type: 'triangle', dur: 0.22, vol: 0.24, at: now + i * 0.08 });
            this.tone({ freq: f * 2, type: 'sine', dur: 0.16, vol: 0.08, at: now + i * 0.08 });
          });
          this.noise({ dur: 0.5, vol: 0.05, filterFreq: 8000, filterType: 'highpass', at: now + 0.4 });
          break;
        }
        case 'pest': {
          // Squeaky descending chirp, twice.
          for (let r = 0; r < 2; r++) {
            this.tone({ freq: 1400, freqEnd: 700, type: 'square', dur: 0.09, vol: 0.07, at: now + r * 0.12 });
          }
          break;
        }
        case 'pop': {
          // Small UI pop (panel opened / tab switched).
          this.tone({ freq: 500, freqEnd: 900, type: 'sine', dur: 0.07, vol: 0.16 });
          break;
        }
        case 'sprout': {
          // A seedling poking up: quick rising chirp + soft thump.
          this.noise({ dur: 0.06, vol: 0.08, filterFreq: 900, filterType: 'lowpass' });
          this.tone({ freq: 520, freqEnd: 940, type: 'sine', dur: 0.14, vol: 0.18, at: now + 0.04 });
          break;
        }
        case 'bird': {
          // One distant birdsong chirp (also used by the music scheduler).
          this.chirp(now);
          break;
        }
        case 'ribbon': {
          // Medal fanfare for a newly earned ribbon: bright C major
          // arpeggio up and back, with a shimmer.
          const seq = [523.25, 659.25, 783.99, 1046.5, 783.99, 1046.5];
          seq.forEach((f, i) => {
            this.tone({ freq: f, type: 'triangle', dur: 0.16, vol: 0.26, at: now + i * 0.08 });
          });
          this.noise({ dur: 0.4, vol: 0.05, filterFreq: 7000, filterType: 'highpass', at: now + 0.4 });
          break;
        }
        case 'season': {
          // Season-change fanfare: a slow, wide C–G–C' call, then a
          // bright reply — the sound of a new season arriving.
          const seq = [261.63, 392.0, 523.25, 659.25, 783.99];
          seq.forEach((f, i) => {
            this.tone({ freq: f, type: 'sine', dur: 0.4, vol: 0.24, at: now + i * 0.16 });
            this.tone({ freq: f / 2, type: 'sine', dur: 0.4, vol: 0.1, at: now + i * 0.16 });
          });
          this.chirp(now + 0.9);
          break;
        }
        default:
          this.tone({ freq: 700, freqEnd: 900, type: 'triangle', dur: 0.06, vol: 0.18 });
          break;
      }
      return true;
    } catch (e) {
      return false;
    }
  }

  // --- Generative music -----------------------------------------------------
  // startMusic() — begins the lookahead scheduler (25ms tick, 0.12s horizon).
  // Each bar is 8 eighth-notes at ~100 BPM (0.3s per step, 2.4s per bar).
  // Per bar: a new pad chord (slow attack, 2.4s), a low bass root on step 0,
  // and a sparse pentatonic pluck melody (plays on ~55% of steps, with a
  // tendency to step to a neighbouring scale degree, so it sounds composed
  // rather than random). Volume stays low under the SFX bus.
  startMusic() {
    try {
      if (this.musicOn) return true;
      if (!this.ensure()) return false;
      this.musicOn = true;
      this.nextNoteTime = this.ctx.currentTime + 0.1;
      this.bar = 0;
      this.step = 0;
      this._melodyIdx = 4; // start mid-scale
      this._startPad();
      this.musicTimer = setInterval(() => this._schedule(), 25);
      return true;
    } catch (e) {
      this.musicOn = false;
      return false;
    }
  }

  stopMusic() {
    try {
      this.musicOn = false;
      if (this.musicTimer != null) {
        clearInterval(this.musicTimer);
        this.musicTimer = null;
      }
      this._stopPad();
    } catch (e) { /* ignore */ }
    return !this.musicOn;
  }

  // Scheduler tick: schedule notes up to 0.12s ahead of the audio clock.
  _schedule() {
    try {
      if (!this.musicOn || !this.ready) return;
      const STEP_DUR = 0.3; // 8th note at 100 BPM
      while (this.nextNoteTime < this.ctx.currentTime + 0.12) {
        this._scheduleStep(this.nextNoteTime, this.bar, this.step);
        this.nextNoteTime += STEP_DUR;
        this.step++;
        if (this.step >= 8) {
          this.step = 0;
          this.bar = (this.bar + 1) % PAD_CHORDS.length;
          this._startPad();
        }
      }
    } catch (e) { /* scheduler must never throw */ }
  }

  _scheduleStep(t, bar, step) {
    try {
      // Bass root on the downbeat of each bar.
      if (step === 0) {
        this.tone({ freq: BASS_ROOTS[bar % BASS_ROOTS.length], type: 'sine', dur: 2.2, vol: 0.14, at: t, bus: this.musicGain, attack: 0.05 });
      }
      // Sparse melody: play on most steps but leave breathing room.
      const scale = this.scale || PENTA;
      const r = Math.random();
      if (r < 0.55) {
        // Random-walk the melody index (neighbour steps sound composed).
        const move = Math.floor(Math.random() * 5) - 2; // -2..+2
        this._melodyIdx = Math.max(0, Math.min(scale.length - 1, (this._melodyIdx || 4) + move));
        const f = scale[this._melodyIdx];
        this.pluck(f, t, 0.16);
        // Occasional harmony third above.
        if (Math.random() < 0.25 && this._melodyIdx + 2 < scale.length) {
          this.pluck(scale[this._melodyIdx + 2], t, 0.07);
        }
      } else if (r < 0.65) {
        // Occasional soft rest-note: a low chord tone.
        this.pluck(scale[0] * 2, t, 0.06);
      }
      // A distant bird every few bars (step 0 of every 4th bar).
      if (step === 0 && bar % 4 === 0 && Math.random() < 0.6) {
        this.chirp(t + 0.6);
      }
    } catch (e) { /* ignore */ }
  }

  // Pad: one chord per bar, slow attack (1.2s) and release (1.2s) so chords
  // crossfade instead of stepping. Old pad nodes are faded out, not cut.
  _startPad() {
    try {
      if (!this.ready) return;
      const chord = PAD_CHORDS[this.bar % PAD_CHORDS.length];
      const t = this.ctx.currentTime;
      const nodes = [];
      for (const f of chord) {
        const osc = this.ctx.createOscillator();
        osc.type = 'sine';
        osc.frequency.value = f;
        // Gentle detune shimmer: a second osc 3 cents sharp, very quiet.
        const osc2 = this.ctx.createOscillator();
        osc2.type = 'triangle';
        osc2.frequency.value = f;
        osc2.detune.value = 4;
        const g = this.ctx.createGain();
        g.gain.setValueAtTime(0.0001, t);
        g.gain.linearRampToValueAtTime(0.05, t + 1.2);
        g.gain.setValueAtTime(0.05, t + 1.6);
        g.gain.linearRampToValueAtTime(0.0001, t + 2.6);
        osc.connect(g);
        osc2.connect(g);
        g.connect(this.musicGain);
        osc.start(t);
        osc2.start(t);
        osc.stop(t + 2.7);
        osc2.stop(t + 2.7);
        nodes.push({ osc, osc2, g });
      }
      this._stopPad(0.4);
      this.padNodes = nodes;
    } catch (e) { /* ignore */ }
  }

  _stopPad(fadeSeconds) {
    try {
      if (!this.padNodes) return;
      const t = this.ctx ? this.ctx.currentTime : 0;
      const fade = fadeSeconds != null ? fadeSeconds : 0.2;
      for (const n of this.padNodes) {
        try {
          n.g.gain.cancelScheduledValues(t);
          n.g.gain.setValueAtTime(Math.max(0.0001, n.g.gain.value), t);
          n.g.gain.linearRampToValueAtTime(0.0001, t + fade);
          n.osc.stop(t + fade + 0.05);
          n.osc2.stop(t + fade + 0.05);
        } catch (e) { /* node already stopped */ }
      }
      this.padNodes = null;
    } catch (e) { /* ignore */ }
  }
}

// Default singleton: main.js can `import { audio } from './audio.js'` and
// just call audio.ensure() / audio.play('coin') without managing instances.
export const audio = new AudioSys();

// Convenience: play a named SFX on the singleton (no-op without audio).
export function playSfx(name) {
  try { return audio.play(name); } catch (e) { return false; }
}
