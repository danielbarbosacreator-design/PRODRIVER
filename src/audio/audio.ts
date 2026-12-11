/**
 * Áudio automotivo (Web Audio API).
 * - Motor com gravações: loops curtos por RPM/carga (public/assets/audio/engine/<perfil>/profile.json),
 *   crossfade entre os dois loops mais próximos, pitch pelo RPM real, filtro pela carga do motor.
 * - Sem gravações para o perfil: síntese TEMPORÁRIA (identificada no HUD/créditos).
 * - Turbo (assobio + alívio), trocas de marcha, limitador, pneus, vento, superfícies, lombadas, impactos e buzina.
 */
export interface AudioState {
  rpm: number; redline: number; idle: number; throttle: number; load: number; limiter: boolean;
  cylinders: number; speed: number; skid: number; surface: 'road' | 'grass' | 'dirt' | 'gravel'; grounded: boolean;
  boost: number; turbo: boolean; bump: number; engineVolume: number;
  /** pneus (TireFx, a partir da física): cantando, travando, patinando, ABS, spray, fora de estrada, retomada */
  tire?: { squeal: number; lock: number; spin: number; abs: number; wet: number; offroad: number; offroadKind: 'grass' | 'dirt' | 'gravel' | null; recovery: number };
}

interface SampleDef { file: string; rpm: number; load: 'on' | 'off' }
interface Voice { def: SampleDef; src: AudioBufferSourceNode; gain: GainNode }

export class AudioEngine {
  ctx: AudioContext | null = null;
  private master!: GainNode;
  private noise!: AudioBuffer;
  engineMode: 'sintetizado (temporário)' | 'gravações' | 'desligado' = 'desligado';
  private engineBus!: GainNode;
  private engineLP!: BiquadFilterNode;
  // síntese
  private osc: OscillatorNode[] = [];
  private oscGain: GainNode[] = [];
  private synthFilter!: BiquadFilterNode;
  private synthGain!: GainNode;
  private intake!: { f: BiquadFilterNode; g: GainNode };
  // gravações
  private on: Voice[] = [];
  private off: Voice[] = [];
  // camadas
  private skid!: { f: BiquadFilterNode; g: GainNode }; // travamento (raspado largo)
  private squealA!: { f: BiquadFilterNode; g: GainNode }; // pneu cantando (banda estreita)
  private squealB!: { f: BiquadFilterNode; g: GainNode }; // harmônico
  private spinChirp!: { f: BiquadFilterNode; g: GainNode }; // patinada
  private spray!: { f: BiquadFilterNode; g: GainNode }; // água
  private swish!: { f: BiquadFilterNode; g: GainNode }; // grama
  private absBus: GainNode | null = null;
  private absDepth: GainNode | null = null;
  private tTime = 0;
  private rumble!: { f: BiquadFilterNode; g: GainNode };
  private gravel!: { f: BiquadFilterNode; g: GainNode };
  private wind!: { f: BiquadFilterNode; g: GainNode };
  private ambience!: { f: BiquadFilterNode; g: GainNode };
  private whistle: { o: OscillatorNode; g: GainNode } | null = null;
  private horn: { o: OscillatorNode[]; g: GainNode } | null = null;
  private shiftDip = 0;
  private lastThrottle = 0;
  private lastBoost = 0;
  private popTimer = 0;
  private bumpCool = 0;
  volume = 0.8;

  async init(profile: string) {
    if (this.ctx) return;
    this.ctx = new AudioContext();
    const c = this.ctx;
    this.master = c.createGain();
    this.master.gain.value = this.volume;
    const comp = c.createDynamicsCompressor();
    comp.threshold.value = -12;
    comp.ratio.value = 3;
    this.master.connect(comp).connect(c.destination);
    this.noise = c.createBuffer(1, c.sampleRate * 2, c.sampleRate);
    const d = this.noise.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    this.engineLP = c.createBiquadFilter();
    this.engineLP.type = 'lowpass';
    this.engineLP.Q.value = 0.7;
    this.engineBus = c.createGain();
    this.engineBus.gain.value = 0;
    this.engineBus.connect(this.engineLP).connect(this.master);

    this.profile = profile;
    const loaded = await this.loadSamples(profile).catch((e) => { console.warn('[áudio] amostras', e); return false; });
    if (!loaded) this.buildSynth();
    this.skid = this.noiseLayer('bandpass', 1100, 1.1);
    this.squealA = this.noiseLayer('bandpass', 1150, 14);
    this.squealB = this.noiseLayer('bandpass', 2350, 11);
    this.spinChirp = this.noiseLayer('bandpass', 1900, 9);
    this.spray = this.noiseLayer('highpass', 3200, 0.7);
    this.swish = this.noiseLayer('bandpass', 2400, 0.9);
    // ABS: ronco grave pulsando ~14 Hz (modulação de ganho por LFO quadrado)
    {
      const bus = c.createGain();
      bus.gain.value = 0;
      const lp = this.noiseLayer('lowpass', 160, 0.9, bus);
      lp.g.gain.value = 1;
      const lfo = c.createOscillator();
      lfo.type = 'square';
      lfo.frequency.value = 14;
      const depth = c.createGain();
      depth.gain.value = 0;
      lfo.connect(depth).connect(bus.gain);
      lfo.start();
      bus.connect(this.master);
      this.absBus = bus;
      this.absDepth = depth;
    }
    this.rumble = this.noiseLayer('lowpass', 220, 0.8);
    this.gravel = this.noiseLayer('highpass', 2600, 0.7);
    this.wind = this.noiseLayer('lowpass', 500, 0.5);
    this.ambience = this.noiseLayer('lowpass', 180, 0.4);
    this.ambience.g.gain.value = 0.02;
    const o = c.createOscillator();
    o.type = 'sine';
    const g = c.createGain();
    g.gain.value = 0;
    o.connect(g).connect(this.master);
    o.start();
    this.whistle = { o, g };
  }

  setVolume(v: number) {
    this.volume = v;
    if (this.master) this.master.gain.value = v;
  }

  suspend(on: boolean) {
    if (!this.ctx) return;
    if (on) void this.ctx.suspend(); else void this.ctx.resume();
  }

  private noiseLayer(type: BiquadFilterType, freq: number, q: number, dest?: AudioNode) {
    const c = this.ctx!;
    const src = c.createBufferSource();
    src.buffer = this.noise;
    src.loop = true;
    const f = c.createBiquadFilter();
    f.type = type; f.frequency.value = freq; f.Q.value = q;
    const g = c.createGain();
    g.gain.value = 0;
    src.connect(f).connect(g).connect(dest ?? this.master);
    src.start(0, Math.random() * 1.5);
    return { f, g };
  }

  private profile = '';
  /** Troca o perfil de motor (garagem): descarta as vozes atuais e carrega gravações do perfil ou o sintetizador. */
  async setProfile(profile: string) {
    const c = this.ctx;
    if (!c || profile === this.profile) { this.profile = profile; return; }
    this.profile = profile;
    const old = this.engineBus, oldOn = this.on, oldOff = this.off, oldOsc = this.osc;
    old.gain.setTargetAtTime(0, c.currentTime, 0.05);
    setTimeout(() => {
      for (const v of new Set([...oldOn, ...oldOff])) { try { v.src.stop(); } catch { /* já parada */ } }
      for (const o of oldOsc) { try { o.stop(); } catch { /* já parado */ } }
      old.disconnect();
    }, 400);
    this.engineBus = c.createGain();
    this.engineBus.gain.value = 0;
    this.engineBus.connect(this.engineLP);
    this.on = []; this.off = []; this.osc = []; this.oscGain = [];
    this.engineMode = 'desligado';
    const loaded = await this.loadSamples(profile).catch(() => false);
    if (!loaded) this.buildSynth();
  }

  private async loadSamples(profile: string): Promise<boolean> {
    const c = this.ctx!;
    const base = `assets/audio/engine/${profile}/`;
    const r = await fetch(base + 'profile.json', { cache: 'no-cache' });
    if (!r.ok) return false;
    const p = (await r.json()) as { samples: SampleDef[] };
    if (!p.samples?.length) return false;
    for (const def of p.samples) {
      const buf = await c.decodeAudioData(await (await fetch(base + def.file)).arrayBuffer());
      const src = c.createBufferSource();
      src.buffer = buf;
      src.loop = true;
      const gain = c.createGain();
      gain.gain.value = 0;
      src.connect(gain).connect(this.engineBus);
      src.start(0, Math.random() * buf.duration);
      (def.load === 'off' ? this.off : this.on).push({ def, src, gain });
    }
    this.on.sort((a, b) => a.def.rpm - b.def.rpm);
    this.off.sort((a, b) => a.def.rpm - b.def.rpm);
    if (!this.off.length) this.off = this.on; // sem amostras de desaceleração: usa as de carga, abafadas pelo filtro
    this.engineMode = 'gravações';
    return true;
  }

  private buildSynth() {
    const c = this.ctx!;
    const n = 32;
    const real = new Float32Array(n), imag = new Float32Array(n);
    for (let k = 1; k < n; k++) imag[k] = (1 / Math.pow(k, 0.9)) * (k % 2 === 0 ? 1.25 : 0.85) * (k === 1 ? 1.4 : 1);
    const wave = c.createPeriodicWave(real, imag);
    const shaper = c.createWaveShaper();
    const curve = new Float32Array(1024);
    for (let i = 0; i < 1024; i++) { const x = (i / 1023) * 2 - 1; curve[i] = Math.tanh(x * 2.2); }
    shaper.curve = curve;
    this.synthFilter = c.createBiquadFilter();
    this.synthFilter.type = 'lowpass';
    this.synthFilter.Q.value = 1.1;
    this.synthGain = c.createGain();
    this.synthGain.gain.value = 0;
    const mix = c.createGain();
    mix.connect(shaper).connect(this.synthFilter).connect(this.synthGain).connect(this.engineBus);
    for (const [type, g] of [['custom', 0.55], ['sawtooth', 0.18], ['custom', 0.16], ['triangle', 0.22]] as [string, number][]) {
      const o = c.createOscillator();
      if (type === 'custom') o.setPeriodicWave(wave); else o.type = type as OscillatorType;
      const og = c.createGain();
      og.gain.value = g;
      o.connect(og).connect(mix);
      o.start();
      this.osc.push(o);
      this.oscGain.push(og);
    }
    this.intake = this.noiseLayer('bandpass', 400, 1.3, this.engineBus);
    this.engineMode = 'sintetizado (temporário)';
  }

  /** Pesos de crossfade (potência constante) entre os dois loops mais próximos do RPM. */
  private mixVoices(voices: Voice[], rpm: number, level: number, t: number) {
    const n = voices.length;
    let i = 0;
    while (i < n - 1 && voices[i + 1].def.rpm <= rpm) i++;
    for (let k = 0; k < n; k++) {
      const v = voices[k];
      let w = 0;
      if (rpm <= voices[0].def.rpm) w = k === 0 ? 1 : 0;
      else if (rpm >= voices[n - 1].def.rpm) w = k === n - 1 ? 1 : 0;
      else if (k === i || k === i + 1) {
        const a = voices[i].def.rpm, b = voices[i + 1].def.rpm;
        const x = (rpm - a) / (b - a);
        w = k === i ? Math.cos((x * Math.PI) / 2) : Math.sin((x * Math.PI) / 2);
      }
      v.src.playbackRate.setTargetAtTime(Math.min(2.2, Math.max(0.5, rpm / v.def.rpm)), t, 0.02);
      v.gain.gain.setTargetAtTime(w * level, t, 0.03);
    }
  }

  update(s: AudioState, dt: number) {
    const c = this.ctx;
    if (!c) return;
    const t = c.currentTime;
    const rpmN = Math.min(1, Math.max(0, (s.rpm - s.idle) / (s.redline - s.idle)));
    const onLoad = Math.min(1, Math.max(0, (s.load + 0.1) / 0.6));
    if (s.throttle < 0.1 && this.lastThrottle > 0.6 && s.rpm > s.redline * 0.5) this.popTimer = 0.6;
    // alívio do turbo ao tirar o pé com pressão alta
    if (s.turbo && this.lastBoost > 0.5 && s.throttle < 0.15 && this.lastThrottle > 0.5) this.blowOff(this.lastBoost);
    this.lastThrottle = s.throttle;
    this.lastBoost = s.boost;
    this.popTimer = Math.max(0, this.popTimer - dt);
    this.shiftDip = Math.max(0, this.shiftDip - dt);
    this.bumpCool = Math.max(0, this.bumpCool - dt);
    const dip = this.shiftDip > 0 ? 0.5 : 1;
    const limiterMod = s.limiter ? 0.55 + 0.45 * Math.sign(Math.sin(t * 2 * Math.PI * 17)) : 1;
    const vol = s.engineVolume;
    this.engineBus.gain.setTargetAtTime((0.5 + 0.5 * Math.max(s.throttle, onLoad * 0.8)) * (0.75 + 0.25 * rpmN) * dip * limiterMod * vol, t, 0.03);
    this.engineLP.frequency.setTargetAtTime(700 + 11000 * Math.pow(onLoad, 1.3) + 1500 * rpmN, t, 0.05);

    if (this.engineMode === 'gravações') {
      if (this.off !== this.on) {
        this.mixVoices(this.on, s.rpm, onLoad, t);
        this.mixVoices(this.off, s.rpm, (1 - onLoad) * 1.1, t);
      } else this.mixVoices(this.on, s.rpm, 1, t); // só amostras de carga: o filtro abafa na desaceleração
    } else if (this.engineMode === 'sintetizado (temporário)') {
      const fire = (s.rpm / 60) * (s.cylinders / 2);
      [1, 0.5, 2.01, 0.25].forEach((m, i) => this.osc[i].frequency.setTargetAtTime(fire * m, t, 0.02));
      this.oscGain[2].gain.setTargetAtTime(0.06 + 0.22 * Math.max(0, s.load) * rpmN, t, 0.05);
      this.synthFilter.frequency.setTargetAtTime(260 + rpmN * 1900 + Math.max(0, s.load) * 1400, t, 0.05);
      this.synthGain.gain.setTargetAtTime(0.35 + rpmN * 0.3, t, 0.05);
      this.intake.f.frequency.setTargetAtTime(fire * 3.5, t, 0.05);
      const pops = this.popTimer > 0 && Math.random() < 0.08 ? 0.35 : 0;
      this.intake.g.gain.setTargetAtTime(s.throttle * rpmN * 0.09 + pops, t, pops ? 0.005 : 0.05);
    }
    // turbo: assobio proporcional à pressão
    if (this.whistle) {
      this.whistle.o.frequency.setTargetAtTime(2600 + s.boost * 3200 + rpmN * 1200, t, 0.05);
      this.whistle.g.gain.setTargetAtTime(s.turbo ? Math.pow(s.boost, 2) * 0.018 * vol : 0, t, 0.08);
    }

    const sp = Math.abs(s.speed);
    const road = s.surface === 'road';
    this.tTime += dt;
    const ti = s.tire;
    if (ti) {
      // pneu cantando: duas bandas estreitas com leve oscilação de altura (soa tonal, não chiado)
      const sq = s.grounded ? Math.pow(ti.squeal, 1.3) : 0;
      const wob = Math.sin(this.tTime * 9.3) * 35 + Math.sin(this.tTime * 23.1) * 18;
      this.squealA.g.gain.setTargetAtTime(sq * 0.55, t, 0.05);
      this.squealA.f.frequency.setTargetAtTime(980 + ti.squeal * 420 + Math.min(sp, 40) * 3 + wob, t, 0.03);
      this.squealB.g.gain.setTargetAtTime(sq * 0.22, t, 0.05);
      this.squealB.f.frequency.setTargetAtTime(2150 + ti.squeal * 600 + wob * 2, t, 0.03);
      // travamento: raspado largo e áspero, proporcional à velocidade de deslizamento
      const lk = s.grounded ? ti.lock * Math.min(1, sp / 12) : 0;
      this.skid.g.gain.setTargetAtTime(Math.pow(lk, 1.2) * (road ? 0.5 : 0.15), t, 0.03);
      this.skid.f.frequency.setTargetAtTime(800 + lk * 700, t, 0.05);
      // patinada: chiado agudo
      this.spinChirp.g.gain.setTargetAtTime(s.grounded && road ? Math.pow(ti.spin, 1.2) * 0.38 : 0, t, 0.04);
      this.spinChirp.f.frequency.setTargetAtTime(1700 + ti.spin * 700 + wob, t, 0.03);
      // ABS pulsando
      if (this.absBus && this.absDepth) {
        const a = ti.abs > 0 && s.grounded ? 0.16 : 0;
        this.absBus.gain.setTargetAtTime(a, t, 0.02);
        this.absDepth.gain.setTargetAtTime(a, t, 0.02);
      }
      // água, grama, terra/cascalho
      this.spray.g.gain.setTargetAtTime(s.grounded ? ti.wet * 0.2 : 0, t, 0.06);
      this.swish.g.gain.setTargetAtTime(s.grounded && ti.offroadKind === 'grass' ? ti.offroad * 0.22 : 0, t, 0.05);
      if (ti.recovery > 0) this.chirp(Math.min(1, ti.recovery));
    }
    const rough = road ? 0.012 : s.surface === 'grass' ? 0.12 : s.surface === 'dirt' ? 0.16 : 0.1;
    this.rumble.g.gain.setTargetAtTime(s.grounded ? Math.min(0.35, sp * rough * 0.12) : 0, t, 0.08);
    const offSlide = ti && (ti.offroadKind === 'gravel' || ti.offroadKind === 'dirt') ? ti.offroad * 0.22 : 0;
    this.gravel.g.gain.setTargetAtTime(s.grounded && (s.surface === 'gravel' || s.surface === 'dirt') ? Math.min(0.12, sp * 0.008) * (s.surface === 'gravel' ? 1 : 0.5) + offSlide : 0, t, 0.06);
    this.wind.g.gain.setTargetAtTime(Math.min(0.3, Math.pow(sp / 45, 2) * 0.3), t, 0.1);
    this.wind.f.frequency.setTargetAtTime(300 + sp * 14, t, 0.1);
    // lombadas / meio-fio: batida da suspensão
    if (s.bump > 0.7 && this.bumpCool <= 0) { this.thump(Math.min(1, (s.bump - 0.7) / 2.5)); this.bumpCool = 0.18; }
  }

  /** Retomada de aderência: "chirp" curto descendo de tom. */
  private chirp(level: number) {
    const c = this.ctx;
    if (!c) return;
    const src = c.createBufferSource();
    src.buffer = this.noise;
    const f = c.createBiquadFilter();
    f.type = 'bandpass'; f.Q.value = 12;
    f.frequency.setValueAtTime(1900, c.currentTime);
    f.frequency.exponentialRampToValueAtTime(1100, c.currentTime + 0.16);
    const g = c.createGain();
    g.gain.setValueAtTime(0.0001, c.currentTime);
    g.gain.exponentialRampToValueAtTime(0.5 * level, c.currentTime + 0.02);
    g.gain.exponentialRampToValueAtTime(0.001, c.currentTime + 0.18);
    src.connect(f).connect(g).connect(this.master);
    src.start(0, Math.random());
    src.stop(c.currentTime + 0.25);
  }

  /** Relé das setas: "tic" ao acender, "tac" ao apagar. */
  tick(on: boolean) { this.click(on ? 0.16 : 0.1, on ? 2600 : 1900, 0.025); }

  shift() {
    this.shiftDip = 0.12;
    this.click(0.25, 180, 0.06);
  }

  private click(level: number, freq: number, dur: number) {
    const c = this.ctx;
    if (!c) return;
    const src = c.createBufferSource();
    src.buffer = this.noise;
    const f = c.createBiquadFilter();
    f.type = 'bandpass'; f.frequency.value = freq; f.Q.value = 1.5;
    const g = c.createGain();
    g.gain.setValueAtTime(level, c.currentTime);
    g.gain.exponentialRampToValueAtTime(0.001, c.currentTime + dur);
    src.connect(f).connect(g).connect(this.master);
    src.start(0, Math.random());
    src.stop(c.currentTime + dur + 0.05);
  }

  private blowOff(boost: number) {
    const c = this.ctx;
    if (!c) return;
    const src = c.createBufferSource();
    src.buffer = this.noise;
    const f = c.createBiquadFilter();
    f.type = 'bandpass'; f.Q.value = 1.2;
    f.frequency.setValueAtTime(3200, c.currentTime);
    f.frequency.exponentialRampToValueAtTime(1100, c.currentTime + 0.4);
    const g = c.createGain();
    g.gain.setValueAtTime(0.12 * boost, c.currentTime);
    g.gain.exponentialRampToValueAtTime(0.001, c.currentTime + 0.45);
    src.connect(f).connect(g).connect(this.master);
    src.start(0, Math.random());
    src.stop(c.currentTime + 0.5);
  }

  private thump(v: number) {
    const c = this.ctx;
    if (!c) return;
    const o = c.createOscillator();
    o.type = 'sine';
    o.frequency.setValueAtTime(70, c.currentTime);
    o.frequency.exponentialRampToValueAtTime(35, c.currentTime + 0.15);
    const g = c.createGain();
    g.gain.setValueAtTime(0.25 + v * 0.45, c.currentTime);
    g.gain.exponentialRampToValueAtTime(0.001, c.currentTime + 0.2);
    o.connect(g).connect(this.master);
    o.start();
    o.stop(c.currentTime + 0.25);
    this.click(0.12 + v * 0.2, 400, 0.08);
  }

  impact(force: number) {
    const c = this.ctx;
    if (!c) return;
    const v = Math.min(1, force / 60000);
    const g = c.createGain();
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
      g.gain.value = 0;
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
