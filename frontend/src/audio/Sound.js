import { inRiver, onBridge, onLanding, riverCenter } from '../world/riverTerrain.js';

// Full volume at the water's edge.
export function riverLoudness(river, [x, , z]) {
  const away = Math.max(0, Math.abs(z - riverCenter(river, x)) - river.halfWidth);
  return Math.max(0, 1 - away / 14) ** 2;
}

export function surfaceAt(world, [x, y, z]) {
  const { river } = world;
  if (inRiver(river, x, z) && y < river.waterLevel + 0.02) return 'water';
  if (onBridge(river, x, z) || onLanding(river, x, z)) return 'wood';
  return 'ground';
}

const SCALE = [293.66, 349.23, 392, 440, 523.25, 587.33]; // D minor pentatonic

export class Sound {
  constructor(world) {
    this.world = world;
    this.muted = false;
    this.volume = 0.8;
    try {
      const store = globalThis.localStorage;
      this.muted = store?.getItem('forest-relay-muted') === '1';
      const saved = Number(store?.getItem('forest-relay-volume') ?? NaN);
      if (Number.isFinite(saved)) this.volume = Math.max(0, Math.min(1, saved));
    } catch {
    }
    this.lastGait = 0;
    this.peak = 0;
    this.airborne = false;
    this.nextBird = 3;
    this.nextNote = 0;
  }

  start() {
    if (this.ctx) {
      if (this.ctx.state === 'suspended') void this.ctx.resume().catch(() => {});
      return;
    }
    if (!globalThis.AudioContext) return;
    const ctx = this.ctx = new AudioContext();
    this.master = ctx.createGain();
    this.master.gain.value = this.level;
    this.master.connect(ctx.destination);
    this.noise = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
    this.noise.getChannelData(0).forEach((_, i, data) => { data[i] = Math.random() * 2 - 1; });
    const bed = (type, frequency, q = 0.7) => {
      const source = ctx.createBufferSource(), filter = ctx.createBiquadFilter(), gain = ctx.createGain();
      Object.assign(source, { buffer: this.noise, loop: true });
      filter.type = type;
      filter.frequency.value = frequency;
      filter.Q.value = q;
      gain.gain.value = 0;
      source.connect(filter).connect(gain).connect(this.master);
      source.start();
      return gain;
    };
    this.river = bed('bandpass', 800, 0.5);
    this.wind = bed('lowpass', 260);
  }

  get level() { return this.muted ? 0 : this.volume; }

  setMuted(muted) {
    this.muted = muted;
    this.save();
  }

  setVolume(volume) {
    this.volume = Math.max(0, Math.min(1, Number(volume) || 0));
    this.muted = false;
    this.save();
  }

  save() {
    try {
      globalThis.localStorage?.setItem('forest-relay-muted', this.muted ? '1' : '0');
      globalThis.localStorage?.setItem('forest-relay-volume', String(this.volume));
    } catch {}
    if (this.ctx) this.master.gain.setTargetAtTime(this.level, this.ctx.currentTime, 0.05);
  }

  tone(frequency, delay, length, { type = 'sine', volume = 0.15, slide, pan = 0 } = {}) {
    const ctx = this.ctx;
    const t = ctx.currentTime + delay;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    const panner = ctx.createStereoPanner();
    osc.type = type;
    osc.frequency.setValueAtTime(frequency, t);
    if (slide) osc.frequency.exponentialRampToValueAtTime(slide, t + length);
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.exponentialRampToValueAtTime(volume, t + 0.015);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + length);
    panner.pan.value = pan;
    osc.connect(gain).connect(panner).connect(this.master);
    osc.start(t);
    osc.stop(t + length + 0.05);
  }

  burst(type, frequency, length, volume) {
    const ctx = this.ctx;
    const t = ctx.currentTime;
    const source = ctx.createBufferSource();
    const filter = ctx.createBiquadFilter(), gain = ctx.createGain();
    source.buffer = this.noise;
    filter.type = type;
    filter.frequency.value = frequency;
    gain.gain.setValueAtTime(volume, t);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + length);
    source.connect(filter).connect(gain).connect(this.master);
    source.start(t, Math.random(), length + 0.05);
  }

  step(surface) {
    if (surface === 'water') {
      this.burst('highpass', 1400, 0.2, 0.25);
    } else if (surface === 'wood') {
      this.burst('bandpass', 1100, 0.07, 0.35);
      this.tone(170, 0, 0.08, { volume: 0.12 });
    } else {
      this.burst('lowpass', 450, 0.08, 0.4);
    }
  }

  play(name) {
    if (!this.ctx) return;
    if (name === 'pickup') [587.33, 783.99, 1174.66].forEach((f, i) => this.tone(f, i * 0.09, 0.5, { type: 'triangle', volume: 0.12 }));
    if (name === 'talk') [440, 523.25].forEach((f, i) => this.tone(f, i * 0.07, 0.18, { volume: 0.08 }));
    if (name === 'jump') this.tone(260, 0, 0.18, { type: 'triangle', volume: 0.08, slide: 520 });
    if (name === 'land') this.burst('lowpass', 300, 0.12, 0.5);
  }

  update(time, pose) {
    if (!this.ctx) return;
    const now = this.ctx.currentTime, position = pose.rootPosition;
    this.river.gain.setTargetAtTime(0.5 * riverLoudness(this.world.river, position), now, 0.3);
    this.wind.gain.setTargetAtTime(0.05 + 0.03 * Math.sin(time * 0.4), now, 1);
    // Play one step per gait sign change.
    const gait = pose.gait ?? 0;
    if (gait * this.lastGait < 0 && this.peak > 0.25) {
      this.step(surfaceAt(this.world, position));
      this.peak = 0;
    }
    this.peak = Math.max(this.peak, Math.abs(gait));
    if (gait) this.lastGait = gait;
    if (pose.verticalSpeed > 1 && !this.airborne) {
      this.airborne = true;
      this.play('jump');
    } else if (this.airborne && pose.verticalSpeed === 0) {
      this.airborne = false;
      this.play('land');
    }
    if (time > this.nextBird) {
      const base = 2400 + Math.random() * 1200;
      const pan = Math.random() * 1.6 - 0.8;
      const chirps = 2 + Math.floor(Math.random() * 3);
      for (let i = 0; i < chirps; i++) this.tone(base, i * 0.11, 0.09, { volume: 0.03, slide: base * 1.4, pan });
      this.nextBird = time + 4 + Math.random() * 8;
    }
    if (time > this.nextNote) {
      const note = SCALE[Math.floor(Math.random() * SCALE.length)] / 2;
      if (Math.random() < 0.7) this.tone(note, 0, 2.4, { type: 'triangle', volume: 0.035 });
      this.nextNote = time + 0.8 + Math.random() * 0.8;
    }
  }
}
