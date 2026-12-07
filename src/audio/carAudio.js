// All car sound: engine (AudioWorklet synth) + tyres on gravel/grass, skids, wind, landings and crashes.
import { Gearbox, GEARBOX_PRESETS } from './gearbox.js';
import { Horn } from './horn.js';

export class CarAudio {
  constructor() {
    this.ctx = null;
    this.ready = false;
    this.muted = localStorage.getItem('rp-muted') === '1';
    this.active = false;
    this.sound = { engine: 'rally4', gearbox: 'rally', volume: 0.85 };
    this.gearbox = new Gearbox();
    this.lastGear = 1;
    this.state = { rpm: 950, gear: 1 };
  }

  // Browsers only allow sound after a click/key press, so call this from an input event.
  async start(offlineCtx) {
    if (this.ctx) { if (this.ctx.state !== 'running' && !offlineCtx) this.ctx.resume(); return; }
    const ctx = this.ctx = offlineCtx || new AudioContext({ latencyHint: 'interactive' });
    await ctx.audioWorklet.addModule(new URL('./engineWorklet.js', import.meta.url));

    // master chain: everything → compressor (glues it together, stops clipping) → speakers
    this.master = ctx.createGain();
    this.master.gain.value = this.muted || !this.active ? 0 : 0.9;
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -14; comp.knee.value = 10; comp.ratio.value = 4; comp.attack.value = 0.004; comp.release.value = 0.2;
    this.master.connect(comp).connect(ctx.destination);

    // engine
    this.engineGain = ctx.createGain();
    this.engineGain.gain.value = this.sound.volume;
    this.engineGain.connect(this.master);
    this.makeEngine();

    // noise textures
    const white = this.makeWhite(2.5), gravel = this.makeGravel(3);
    this.thumpBuf = this.makeThump(false);
    this.crashBuf = this.makeThump(true);
    this.clunkBuf = this.makeClunk();

    const loop = (buf, rate = 1) => { const s = ctx.createBufferSource(); s.buffer = buf; s.loop = true; s.playbackRate.value = rate; s.start(ctx.currentTime + Math.random() * 0.5); return s; };
    const filt = (type, f, q = 0.7) => { const b = ctx.createBiquadFilter(); b.type = type; b.frequency.value = f; b.Q.value = q; return b; };
    const gain = () => { const g = ctx.createGain(); g.gain.value = 0; return g; };

    // gravel crunch under the tyres
    this.gravelSrc = loop(gravel);
    this.gravelGain = gain();
    this.gravelSrc.connect(filt('highpass', 220)).connect(filt('lowpass', 6500)).connect(this.gravelGain).connect(this.master);
    // tyre roar / grass swish
    this.rollGain = gain();
    this.rollLP = filt('lowpass', 300, 0.5);
    loop(white).connect(this.rollLP).connect(this.rollGain).connect(this.master);
    // sliding: gravel scrabble + a scrape band
    this.skidGain = gain();
    loop(gravel, 1.35).connect(filt('bandpass', 1300, 0.8)).connect(this.skidGain).connect(this.master);
    this.scrapeGain = gain();
    loop(white, 0.9).connect(filt('bandpass', 2400, 2.5)).connect(this.scrapeGain).connect(this.master);
    // wind
    this.windGain = gain();
    this.windLP = filt('lowpass', 500, 0.6);
    loop(white, 0.7).connect(this.windLP).connect(this.windGain).connect(this.master);

    this.ready = true;
  }

  makeEngine() {
    if (this.engine) this.engine.disconnect();
    this.engine = new AudioWorkletNode(this.ctx, 'rally-engine', {
      numberOfInputs: 0, outputChannelCount: [1], processorOptions: { preset: this.sound.engine },
    });
    this.engine.connect(this.engineGain);
    this.p = {
      rpm: this.engine.parameters.get('rpm'), load: this.engine.parameters.get('load'),
      cut: this.engine.parameters.get('cut'), whine: this.engine.parameters.get('whine'),
    };
  }

  // switch engine sound + gearbox when the player changes vehicle
  setVehicle(sound, id = 'rally') {
    this.sound = { ...this.sound, ...sound };
    this.hornId = id;
    if (this.ready) { this.hornNode?.dispose(); this.hornNode = new Horn(this.ctx, this.master, id); }
    this.gearbox = new Gearbox(GEARBOX_PRESETS[this.sound.gearbox]);
    this.lastGear = 1;
    if (this.ready) { this.makeEngine(); this.engineGain.gain.value = this.sound.volume; }
  }

  setMuted(m) {
    this.muted = m;
    localStorage.setItem('rp-muted', m ? '1' : '0');
    this.applyGain();
  }

  // silent while in menus / paused
  setActive(on) {
    this.active = on;
    this.applyGain();
  }

  applyGain() {
    if (this.master) this.master.gain.setTargetAtTime(this.muted || !this.active ? 0 : 0.9, this.ctx.currentTime, 0.08);
  }

  // called every frame
  update(dt, s, at) {
    const g = this.gearbox.update(dt, s);
    this.state = g;
    if (!this.ready) return;
    const t = at ?? this.ctx.currentTime, k = 0.03;
    this.p.rpm.setTargetAtTime(g.rpm, t, 0.015);
    this.p.load.setTargetAtTime(g.load, t, k);
    this.p.cut.setValueAtTime(g.cut, t);
    this.p.whine.setTargetAtTime(Math.abs(s.speed) * 95, t, k);
    if (g.gear !== this.lastGear) { this.oneShot(this.clunkBuf, 0.18, 0.9 + Math.random() * 0.2, t); this.lastGear = g.gear; }

    const v = s.hSpeed;
    const c = s.contact;                           // 0..1 share of wheels on the ground
    const dirt = s.dirt;                           // 0..1 how much of that is dirt
    const sp = Math.min(1, v / 25);
    this.gravelGain.gain.setTargetAtTime(c * dirt * sp * 0.55, t, k);
    this.gravelSrc.playbackRate.setTargetAtTime(0.55 + Math.min(1.2, v / 28), t, k);
    this.rollGain.gain.setTargetAtTime(c * Math.min(1, v / 30) * (0.1 + 0.22 * (1 - dirt)), t, k);
    this.rollLP.frequency.setTargetAtTime(180 + v * 14, t, k);
    const slide = c * Math.min(1, s.slide);
    this.skidGain.gain.setTargetAtTime(slide * (0.25 + 0.45 * dirt), t, 0.04);
    this.scrapeGain.gain.setTargetAtTime(slide * 0.05 * (1 - dirt * 0.6), t, 0.04);
    const w = Math.min(1, v / 40);
    this.windGain.gain.setTargetAtTime(w * w * 0.22 + (c === 0 ? 0.04 : 0), t, 0.1);
    this.windLP.frequency.setTargetAtTime(350 + v * 22, t, 0.1);
  }

  // weather sounds: rain hiss (0..~1.6) and wind (0..1), set every frame
  weather(rain, wind) {
    if (!this.ready) return;
    const ctx = this.ctx;
    if (!this.wx) {
      const len = ctx.sampleRate * 2, buf = ctx.createBuffer(1, len, ctx.sampleRate), d = buf.getChannelData(0);
      for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
      const src = (rate) => { const s = ctx.createBufferSource(); s.buffer = buf; s.loop = true; s.playbackRate.value = rate; s.start(); return s; };
      const f = (type, fr, q = 0.7) => { const b = ctx.createBiquadFilter(); b.type = type; b.frequency.value = fr; b.Q.value = q; return b; };
      const rainG = ctx.createGain(), windG = ctx.createGain();
      rainG.gain.value = windG.gain.value = 0;
      src(1).connect(f('highpass', 900)).connect(f('lowpass', 7000)).connect(rainG).connect(this.master);
      const wf = f('bandpass', 380, 0.6);
      src(0.5).connect(wf).connect(windG).connect(this.master);
      this.wx = { buf, rainG, windG, wf };
    }
    const t = ctx.currentTime, w = this.wx;
    w.rainG.gain.setTargetAtTime(Math.min(1.6, rain) * 0.16, t, 0.5);
    w.windG.gain.setTargetAtTime(wind * (0.22 + 0.1 * Math.sin(t * 0.7)), t, 0.4);
    w.wf.frequency.setTargetAtTime(300 + 220 * Math.sin(t * 0.37) + wind * 200, t, 0.5);
  }
  thunder() {
    if (!this.ready || !this.wx) return;
    const ctx = this.ctx, s = ctx.createBufferSource(), lp = ctx.createBiquadFilter(), g = ctx.createGain(), t = ctx.currentTime;
    s.buffer = this.wx.buf; s.playbackRate.value = 0.35 + Math.random() * 0.15;
    lp.type = 'lowpass'; lp.frequency.value = 220 + Math.random() * 120;
    g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(1.1, t + 0.08); g.gain.exponentialRampToValueAtTime(0.25, t + 0.9); g.gain.exponentialRampToValueAtTime(0.001, t + 3.5);
    s.connect(lp).connect(g).connect(this.master); s.start(t); s.stop(t + 3.6);
  }

  // nitro: a whoosh when it kicks in, and a hiss while it's on
  nitro(on) {
    if (!this.ready || on === this.nitroWas) return;
    this.nitroWas = on;
    const ctx = this.ctx, t = ctx.currentTime;
    if (!this.nx) {
      const len = ctx.sampleRate, buf = ctx.createBuffer(1, len, ctx.sampleRate), d = buf.getChannelData(0);
      for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
      const s = ctx.createBufferSource(), bp = ctx.createBiquadFilter(), g = ctx.createGain();
      s.buffer = buf; s.loop = true; bp.type = 'bandpass'; bp.frequency.value = 1800; bp.Q.value = 0.8; g.gain.value = 0;
      s.connect(bp).connect(g).connect(this.master); s.start();
      this.nx = { buf, bp, g };
    }
    const n = this.nx;
    if (on) {
      // whoosh: a burst sweeping down, then the hiss underneath
      const s = ctx.createBufferSource(), bp = ctx.createBiquadFilter(), g = ctx.createGain();
      s.buffer = n.buf; bp.type = 'bandpass'; bp.Q.value = 1.2;
      bp.frequency.setValueAtTime(3200, t); bp.frequency.exponentialRampToValueAtTime(500, t + 0.5);
      g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(0.5, t + 0.04); g.gain.exponentialRampToValueAtTime(0.001, t + 0.6);
      s.connect(bp).connect(g).connect(this.master); s.start(t); s.stop(t + 0.65);
      n.g.gain.setTargetAtTime(0.09, t, 0.08);
    } else n.g.gain.setTargetAtTime(0, t, 0.12);
  }

  // your horn (held while the key is down)
  horn(on) { if (this.ready) { if (!this.hornNode) this.hornNode = new Horn(this.ctx, this.master, this.hornId); this.hornNode.set(on); } }
  // a horn for another player's car
  // bright bell notes: one for a letter, a rising run when the word's done, pops for fireworks
  chime(kind = 'letter') {
    if (!this.ready) return;
    const ctx = this.ctx, t0 = ctx.currentTime;
    const note = (f, at, len = 0.6, vol = 0.22, type = 'sine') => {
      const o = ctx.createOscillator(), o2 = ctx.createOscillator(), g = ctx.createGain();
      o.type = type; o.frequency.value = f; o2.type = 'sine'; o2.frequency.value = f * 2.01;
      g.gain.setValueAtTime(0, at); g.gain.linearRampToValueAtTime(vol, at + 0.01); g.gain.exponentialRampToValueAtTime(0.001, at + len);
      o.connect(g); o2.connect(g); g.connect(this.master);
      o.start(at); o2.start(at); o.stop(at + len + 0.05); o2.stop(at + len + 0.05);
    };
    if (kind === 'letter') { note(988, t0, 0.35); note(1319, t0 + 0.09, 0.6); }
    else if (kind === 'word') [523, 659, 784, 1047, 1319].forEach((f, i) => note(f, t0 + i * 0.11, 0.9, 0.2, 'triangle'));
    else if (kind === 'warn') note(880, t0, 0.18, 0.16, 'square');                  // off-line countdown tick
    else if (kind === 'cancel') { note(440, t0, 0.3, 0.18, 'square'); note(294, t0 + 0.16, 0.5, 0.18, 'square'); }   // run cancelled
    else if (kind === 'pop') this.oneShot(this.thumpBuf, 0.25, 1.6 + Math.random() * 0.6);
  }

  makeHorn(id) { return this.ready ? new Horn(this.ctx, this.master, id) : null; }

  land(strength, at) { if (this.ready) this.oneShot(this.thumpBuf, Math.min(1, 0.25 + strength) * 0.9, 0.9 + Math.random() * 0.2, at); }
  crash(strength, at) { if (this.ready) this.oneShot(this.crashBuf, Math.min(1, strength) * 0.8, 0.85 + Math.random() * 0.3, at); }

  oneShot(buf, vol, rate = 1, at) {
    const s = this.ctx.createBufferSource();
    s.buffer = buf; s.playbackRate.value = rate;
    const g = this.ctx.createGain(); g.gain.value = vol;
    s.connect(g).connect(this.master);
    s.start(at ?? 0);
  }

  // ------------------------------------------------------------ sound textures (generated once)
  makeWhite(sec) {
    const sr = this.ctx.sampleRate, b = this.ctx.createBuffer(1, sr * sec, sr), d = b.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    return b;
  }

  // lots of tiny random stone clicks over a soft rumble = gravel crunch
  makeGravel(sec) {
    const sr = this.ctx.sampleRate, n = sr * sec, b = this.ctx.createBuffer(1, n, sr), d = b.getChannelData(0);
    let brown = 0;
    for (let i = 0; i < n; i++) { brown = brown * 0.985 + (Math.random() * 2 - 1) * 0.06; d[i] = brown * 0.6; }
    const clicks = sec * 1400;
    for (let c = 0; c < clicks; c++) {
      const start = Math.floor(Math.random() * n);
      const len = Math.floor(sr * (0.0004 + Math.random() * 0.0025));
      const amp = Math.random() ** 2.2 * 0.9;
      const ring = 1500 + Math.random() * 4000;                 // each stone "ticks" at its own pitch
      for (let j = 0; j < len; j++) {
        const env = Math.exp(-6 * j / len);
        d[(start + j) % n] += amp * env * (0.6 * Math.sin(2 * Math.PI * ring * j / sr) + 0.4 * (Math.random() * 2 - 1));
      }
    }
    let peak = 0; for (let i = 0; i < n; i++) peak = Math.max(peak, Math.abs(d[i]));
    for (let i = 0; i < n; i++) d[i] /= peak;
    return b;
  }

  // body thump for landings (and a harsher version for crashes)
  makeThump(crash) {
    const sr = this.ctx.sampleRate, len = Math.floor(sr * (crash ? 0.7 : 0.5)), b = this.ctx.createBuffer(1, len, sr), d = b.getChannelData(0);
    let ph = 0, lp = 0, lp2 = 0;
    for (let i = 0; i < len; i++) {
      const t = i / sr;
      ph += (crash ? 55 : 68) * Math.exp(-t * 6) * 2 * Math.PI / sr + 32 * 2 * Math.PI / sr;
      const body = Math.sin(ph) * Math.exp(-t * (crash ? 7 : 9));
      lp += ((Math.random() * 2 - 1) - lp) * (crash ? 0.25 : 0.12);
      lp2 += (lp - lp2) * 0.3;
      const dirt = lp2 * Math.exp(-t * (crash ? 9 : 14)) * (crash ? 1.6 : 0.9);
      const clunk = (Math.sin(2 * Math.PI * 190 * t) * 0.5 + Math.sin(2 * Math.PI * 330 * t) * 0.3 + (crash ? Math.sin(2 * Math.PI * 517 * t) * 0.35 : 0)) * Math.exp(-t * (crash ? 18 : 30));
      d[i] = Math.tanh((body * 0.9 + dirt + clunk * 0.45) * 1.4) * 0.9;
    }
    return b;
  }

  makeClunk() {
    const sr = this.ctx.sampleRate, len = Math.floor(sr * 0.08), b = this.ctx.createBuffer(1, len, sr), d = b.getChannelData(0);
    for (let i = 0; i < len; i++) {
      const t = i / sr;
      d[i] = (Math.sin(2 * Math.PI * 420 * t) * 0.5 + (Math.random() * 2 - 1) * 0.4) * Math.exp(-t * 70);
    }
    return b;
  }
}
