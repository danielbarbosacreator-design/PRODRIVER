/**
 * Áudio automotivo com Web Audio API.
 * - Motor: usa gravações licenciadas se existirem em /assets/audio/engine/<perfil>/profile.json
 *   (crossfade por RPM e carga). Caso contrário, SÍNTESE TEMPORÁRIA (claramente identificada no HUD).
 * - Pneus, vento, rodagem por superfície, impactos, buzina e trocas de marcha são procedurais.
 */
export interface AudioState {
  rpm: number; redline: number; idle: number; throttle: number; load: number; limiter: boolean;
  cylinders: number; speed: number; skid: number; surface: 'road' | 'grass' | 'dirt' | 'gravel'; grounded: boolean;
}

interface SampleDef { file: string; rpm: number; load: 'on' | 'off' }
interface SampleVoice { def: SampleDef; src: AudioBufferSourceNode; gain: GainNode }

export class AudioEngine {
  ctx: AudioContext | null = null;
  private master!: GainNode;
  private noise!: AudioBuffer;
  engineMode: 'sintetizado (temporário)' | 'gravações' | 'desligado' = 'desligado';
  // síntese
  private osc: OscillatorNode[] = [];
  private oscGain: GainNode[] = [];
  private shaper!: WaveShaperNode;
  private engineFilter!: BiquadFilterNode;
  private engineGain!: GainNode;
  private intake!: { f: BiquadFilterNode; g: GainNode };
  // amostras
  private voices: SampleVoice[] = [];
  // camadas
  private skid!: { f: BiquadFilterNode; g: GainNode };
  private rumble!: { f: BiquadFilterNode; g: GainNode };
  private gravel!: { f: BiquadFilterNode; g: GainNode };
  private wind!: { f: BiquadFilterNode; g: GainNode };
  private ambience!: { f: BiquadFilterNode; g: GainNode };
  private horn: { o: OscillatorNode[]; g: GainNode } | null = null;
  private shiftDip = 0;
  private lastThrottle = 0;
  private popTimer = 0;
  volume = 0.8;

  async init(profile: string) {
    if (this.ctx) return;
    this.ctx = new AudioContext();
    const c = this.ctx;
    this.master = c.createGain();
    this.master.gain.value = this.volume;
    const comp = c.createDynamicsCompressor();
    comp.threshold.value = -14;
    comp.ratio.value = 3;
    this.master.connect(comp).connect(c.destination);
    this.noise = c.createBuffer(1, c.sampleRate * 2, c.sampleRate);
    const d = this.noise.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;

    const loaded = await this.loadSamples(profile).catch(() => false);
    if (!loaded) this.buildSynth();
    this.skid = this.noiseLayer('bandpass', 1300, 2.5);
    this.rumble = this.noiseLayer('lowpass', 220, 0.8);
    this.gravel = this.noiseLayer('highpass', 2600, 0.7);
    this.wind = this.noiseLayer('lowpass', 500, 0.5);
    this.ambience = this.noiseLayer('lowpass', 180, 0.4);
    this.ambience.g.gain.value = 0.025;
  }

  setVolume(v: number) {
    this.volume = v;
    if (this.master) this.master.gain.value = v;
  }

  suspend(on: boolean) {
    if (!this.ctx) return;
    if (on) void this.ctx.suspend(); else void this.ctx.resume();
  }

  private noiseLayer(type: BiquadFilterType, freq: number, q: number) {
    const c = this.ctx!;
    const src = c.createBufferSource();
    src.buffer = this.noise;
    src.loop = true;
    const f = c.createBiquadFilter();
    f.type = type; f.frequency.value = freq; f.Q.value = q;
    const g = c.createGain();
    g.gain.value = 0;
    src.connect(f).connect(g).connect(this.master);
    src.start(0, Math.random() * 1.5);
    return { f, g };
  }

  private async loadSamples(profile: string): Promise<boolean> {
    const c = this.ctx!;
    const base = `/assets/audio/engine/${profile}/`;
    const r = await fetch(base + 'profile.json');
    if (!r.ok) return false;
    const p = (await r.json()) as { samples: SampleDef[] };
    if (!p.samples?.length) return false;
    for (const def of p.samples) {
      const buf = await c.decodeAudioData(await (await fetch(base + def.file)).arrayBuffer());
      const src = c.createBufferSource();
      src.buffer = buf; src.loop = true;
      const gain = c.createGain();
      gain.gain.value = 0;
      src.connect(gain).connect(this.master);
      src.start();
      this.voices.push({ def, src, gain });
    }
    this.engineMode = 'gravações';
    return true;
  }

  private buildSynth() {
    const c = this.ctx!;
    // forma de onda com harmônicos de motor (pulsos de combustão)
    const n = 32;
    const real = new Float32Array(n), imag = new Float32Array(n);
    for (let k = 1; k < n; k++) imag[k] = (1 / Math.pow(k, 0.9)) * (k % 2 === 0 ? 1.25 : 0.85) * (k === 1 ? 1.4 : 1);
    const wave = c.createPeriodicWave(real, imag);
    this.shaper = c.createWaveShaper();
    const curve = new Float32Array(1024);
    for (let i = 0; i < 1024; i++) { const x = (i / 1023) * 2 - 1; curve[i] = Math.tanh(x * 2.2); }
    this.shaper.curve = curve;
    this.engineFilter = c.createBiquadFilter();
    this.engineFilter.type = 'lowpass';
    this.engineFilter.Q.value = 1.1;
    this.engineGain = c.createGain();
    this.engineGain.gain.value = 0;
    const mix = c.createGain();
    mix.connect(this.shaper).connect(this.engineFilter).connect(this.engineGain).connect(this.master);
    const specs: [OscillatorType | 'custom', number, number][] = [['custom', 1, 0.55], ['sawtooth', 0.5, 0.18], ['custom', 2.01, 0.16], ['triangle', 0.25, 0.22]];
    for (const [type, , g] of specs) {
      const o = c.createOscillator();
      if (type === 'custom') o.setPeriodicWave(wave); else o.type = type;
      const og = c.createGain();
      og.gain.value = g;
      o.connect(og).connect(mix);
      o.start();
      this.osc.push(o);
      this.oscGain.push(og);
    }
    this.intake = this.noiseLayer('bandpass', 400, 1.3);
    this.engineMode = 'sintetizado (temporário)';
  }

  update(s: AudioState, dt: number) {
    const c = this.ctx;
    if (!c) return;
    const t = c.currentTime;
    const k = 0.05;
    const rpmN = Math.min(1, Math.max(0, (s.rpm - s.idle) / (s.redline - s.idle)));
    if (s.throttle < 0.1 && this.lastThrottle > 0.6 && s.rpm > s.redline * 0.55) this.popTimer = 0.6;
    this.lastThrottle = s.throttle;
    this.popTimer = Math.max(0, this.popTimer - dt);
    this.shiftDip = Math.max(0, this.shiftDip - dt);
    const dip = this.shiftDip > 0 ? 0.45 : 1;
    const limiterMod = s.limiter ? 0.55 + 0.45 * Math.sign(Math.sin(t * 2 * Math.PI * 17)) : 1;

    if (this.engineMode === 'gravações') {
      // crossfade entre amostras por proximidade de RPM e carga
      const loadOn = Math.max(0, s.load);
      let total = 0;
      const ws = this.voices.map((v) => {
        const dr = Math.abs(s.rpm - v.def.rpm) / 1500;
        const wr = Math.max(0, 1 - dr);
        const wl = v.def.load === 'on' ? loadOn : 1 - loadOn;
        const w = wr * (0.25 + 0.75 * wl);
        total += w;
        return w;
      });
      this.voices.forEach((v, i) => {
        v.src.playbackRate.setTargetAtTime(s.rpm / v.def.rpm, t, 0.03);
        v.gain.gain.setTargetAtTime(((ws[i] / (total || 1)) * 0.8 * dip * limiterMod), t, k);
      });
    } else if (this.engineMode === 'sintetizado (temporário)') {
      const fire = (s.rpm / 60) * (s.cylinders / 2);
      [1, 0.5, 2.01, 0.25].forEach((m, i) => this.osc[i].frequency.setTargetAtTime(fire * m, t, 0.02));
      this.oscGain[2].gain.setTargetAtTime(0.06 + 0.22 * Math.max(0, s.load) * rpmN, t, k);
      this.engineFilter.frequency.setTargetAtTime(260 + rpmN * 1900 + Math.max(0, s.load) * 1400, t, k);
      const vol = (0.13 + rpmN * 0.16 + Math.max(0, s.load) * 0.2) * dip * limiterMod;
      this.engineGain.gain.setTargetAtTime(vol, t, k);
      this.intake.f.frequency.setTargetAtTime(fire * 3.5, t, k);
      const pops = this.popTimer > 0 && Math.random() < 0.08 ? 0.35 : 0;
      this.intake.g.gain.setTargetAtTime(s.throttle * rpmN * 0.09 + pops, t, pops ? 0.005 : k);
    }

    // pneus e superfícies
    const sp = Math.abs(s.speed);
    const road = s.surface === 'road';
    this.skid.g.gain.setTargetAtTime(s.grounded && road ? Math.pow(s.skid, 1.4) * 0.38 : 0, t, 0.04);
    this.skid.f.frequency.setTargetAtTime(900 + s.skid * 700, t, 0.05);
    const rough = s.surface === 'road' ? 0.012 : s.surface === 'grass' ? 0.12 : s.surface === 'dirt' ? 0.16 : 0.1;
    this.rumble.g.gain.setTargetAtTime(s.grounded ? Math.min(0.35, sp * rough * 0.12) : 0, t, 0.08);
    this.gravel.g.gain.setTargetAtTime(s.grounded && (s.surface === 'gravel' || s.surface === 'dirt') ? Math.min(0.12, sp * 0.008) * (s.surface === 'gravel' ? 1 : 0.5) : 0, t, 0.08);
    this.wind.g.gain.setTargetAtTime(Math.min(0.3, Math.pow(sp / 45, 2) * 0.3), t, 0.1);
    this.wind.f.frequency.setTargetAtTime(300 + sp * 14, t, 0.1);
  }

  shift() { this.shiftDip = 0.11; }

  impact(force: number) {
    const c = this.ctx;
    if (!c) return;
    const g = c.createGain();
    const v = Math.min(1, force / 60000);
    g.gain.setValueAtTime(0.25 + v * 0.75, c.currentTime);
    g.gain.exponentialRampToValueAtTime(0.001, c.currentTime + 0.35 + v * 0.3);
    const src = c.createBufferSource();
    src.buffer = this.noise;
    const f = c.createBiquadFilter();
    f.type = 'lowpass'; f.frequency.value = 350 + v * 900;
    src.connect(f).connect(g).connect(this.master);
    src.start(0, Math.random());
    src.stop(c.currentTime + 0.8);
    const o = c.createOscillator();
    o.type = 'sine';
    o.frequency.setValueAtTime(90, c.currentTime);
    o.frequency.exponentialRampToValueAtTime(40, c.currentTime + 0.2);
    const og = c.createGain();
    og.gain.setValueAtTime(0.4 * v + 0.1, c.currentTime);
    og.gain.exponentialRampToValueAtTime(0.001, c.currentTime + 0.25);
    o.connect(og).connect(this.master);
    o.start();
    o.stop(c.currentTime + 0.3);
  }

  setHorn(on: boolean) {
    const c = this.ctx;
    if (!c) return;
    if (on && !this.horn) {
      const g = c.createGain();
      g.gain.value = 0.0;
      g.gain.setTargetAtTime(0.16, c.currentTime, 0.01);
      const f = c.createBiquadFilter();
      f.type = 'bandpass'; f.frequency.value = 900; f.Q.value = 0.7;
      const o = [415, 523].map((fr) => { const x = c.createOscillator(); x.type = 'square'; x.frequency.value = fr; x.connect(f); x.start(); return x; });
      f.connect(g).connect(this.master);
      this.horn = { o, g };
    } else if (!on && this.horn) {
      const h = this.horn;
      h.g.gain.setTargetAtTime(0, c.currentTime, 0.02);
      h.o.forEach((x) => x.stop(c.currentTime + 0.15));
      this.horn = null;
    }
  }
}
