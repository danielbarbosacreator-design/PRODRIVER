import * as THREE from 'three';
import { QUALITY, PHYSICS_HZ, DRIVE_MODES, type DriveMode, type DrivingTuning, type GameSettings } from './core/config';
import { buildTestTrack, cityBumps, TRACK_SPAWN, trackSurfaceAt } from './world/testTrack';
import { TireFx, DRIFT_LABEL } from './fx/tireFx';
import { OpenWorld } from './world/open';
import { FixedLoop } from './core/loop';
import { Input } from './core/input';
import { SaveManager } from './persistence/save';
import { Physics } from './physics/physics';
import { Assets } from './assets/assets';
import { Renderer } from './render/renderer';
import { createMaterials } from './world/materials';
import { buildGround } from './world/ground';
import { buildCity } from './world/city';
import { SPAWN, groundHeight } from './world/layout';
import { RoadGraph } from './traffic/roadGraph';
import { Signals, Traffic } from './traffic/traffic';
import { SPECS, type VehicleSpec } from './vehicle/spec';
import { Vehicle } from './vehicle/vehicle';
import { buildCarRig, type CarRig } from './vehicle/carVisual';
import { Garage, rigGeometry } from './garage/garage';
import { CarLook } from './garage/look';
import { applySetup, defaultSetup, sanitize, type VehicleSetup } from './garage/setup';
import { SetupStore } from './garage/store';
import { ChaseCamera } from './camera/chaseCamera';
import { AudioEngine } from './audio/audio';
import { Hud, el } from './ui/hud';
import { Menu } from './ui/menu';

const app = document.getElementById('app')!;
app.innerHTML = '';

// ---------- tela inicial ----------
const start = el('div', 'start', `<div class="box"><h1>PRO <span>DRIVE</span></h1><h2>CITY LIFE SIMULATOR</h2>
  <div class="bar"><i></i></div><div class="status">Iniciando…</div>
  <button class="go">DIRIGIR</button>
  <p class="note">Projeto experimental • progresso salvo apenas neste navegador (sem sincronização online) • dinheiro 100% virtual</p></div>`);
app.appendChild(start);
const bar = start.querySelector('.bar i') as HTMLElement;
const status = start.querySelector('.status') as HTMLElement;
const progress = (p: number, t: string) => { bar.style.width = `${Math.round(p * 100)}%`; status.textContent = t; };

async function boot() {
  const t0 = performance.now();
  const save = new SaveManager();
  await save.load();
  const settings: GameSettings = save.data.settings;
  const preset = QUALITY[settings.quality];
  progress(0.05, 'Carregando manifesto de assets…');

  const assets = new Assets();
  assets.anisotropy = preset.anisotropy;
  await assets.loadManifest();
  progress(0.12, 'Carregando texturas PBR…');
  await assets.loadTextures(['asphalt', 'sidewalk', 'grass', 'dirt', 'gravel', 'concrete', 'roof', 'plaster']);

  progress(0.3, 'Iniciando física (Rapier)…');
  const physics = new Physics();
  await physics.init();
  physics.timestep = 1 / PHYSICS_HZ;

  const r = new Renderer(app, preset);
  // neblina atmosférica exponencial: montanhas distantes esmaecidas, mas visíveis
  r.scene.fog = new THREE.FogExp2(0xbfd0de, 0.00021);
  progress(0.38, 'Iluminação HDRI…');
  r.setEnvironment(await assets.loadHdri(settings.quality === 'ultra' ? '2k' : '1k'));
  const mats = createMaterials(assets);

  progress(0.45, 'Construindo ruas e terreno…');
  const ground = buildGround(physics, mats);
  r.scene.add(ground.group);
  progress(0.55, 'Construindo bairro…');
  const city = await buildCity(assets, physics, mats, preset.propDensity);
  r.scene.add(city.group);
  const track = buildTestTrack(physics, mats, city.atlas);
  cityBumps(track.group, physics, track.bumpMat);
  r.scene.add(track.group);
  progress(0.62, 'Gerando mundo aberto (4 × 4 km): relevo, rodovia, serra…');
  await new Promise((res) => setTimeout(res, 0));
  const tWorld = performance.now();
  const open = new OpenWorld(physics, mats);
  r.scene.add(open.group);
  const worldLoadMs = performance.now() - tWorld;

  progress(0.75, 'Preparando veículo…');
  const owned = save.data.vehicles.find((v) => v.id === save.data.activeVehicleId)!;
  const qsCar = new URLSearchParams(location.search);
  const modelOk = (id: string) => { const sp = SPECS[id]; return !!sp && (!!sp.modelUrl || assets.has('car-kit', sp.modelFile)); };
  // garagem: veículo ativo e preparação por veículo (padrão: SUV Esportivo). ?carro=suv|<id> força um veículo (testes)
  const store = SetupStore.local(save, 'suv-esportivo');
  const testCar = qsCar.get('carro');
  const wanted = testCar === 'suv' ? 'suv-esportivo' : testCar && SPECS[testCar] ? testCar : store.activeSpec;
  let specId = modelOk(wanted) ? wanted : 'suv-esportivo';
  // ?tracao=fwd|rwd|awd — ferramenta de teste: força o tipo de tração (comparar patinada/efeitos)
  const tracao = qsCar.get('tracao');
  // superfície por posição: zonas da pista de testes (grama/terra/cascalho/molhado) e o resto do mapa
  const surfaceWorld = (x: number, z: number) => trackSurfaceAt(x, z) ?? open.surfaceAt(x, z);
  /** Ajustes de dirigibilidade efetivos: gerais do menu combinados com os da garagem (por veículo). */
  const drivingTuning = (st: VehicleSetup): DrivingTuning => ({
    ...settings.tuning,
    tcs: st.trans.tcs,
    esc: st.trans.esc,
    steerSensitivity: settings.tuning.steerSensitivity * st.trans.steer,
    throttleResponse: settings.tuning.throttleResponse * st.engine.throttle,
  });
  const makeRig = (sp: VehicleSpec) => buildCarRig(assets, sp.modelFile, sp.length, sp.modelYaw, undefined, sp.modelUrl);
  async function buildPlayer(id: string, st: VehicleSetup) {
    const base = SPECS[id];
    let tuned = applySetup(base, st).spec;
    if (tracao === 'fwd' || tracao === 'rwd' || tracao === 'awd') tuned = { ...tuned, transmission: { ...tuned.transmission, drive: tracao } };
    const nr = await makeRig(base);
    const nv = new Vehicle(physics, tuned, drivingTuning(st), surfaceWorld, rigGeometry(nr, base, st.visual.wheelScale));
    nr.alignToCom(tuned.comHeight, nv.wheels[0].local.z);
    nr.addLightsAndPlates(city.plates, owned.plate);
    nr.addHeadlightSpot();
    nr.addIndicators();
    const nl = new CarLook(nr, assets);
    nl.apply(st.visual, st.susp.camberF, st.susp.camberR);
    return { tuned, nr, nv, nl };
  }
  const stored = store.current(specId);
  let setup = sanitize(SPECS[specId], stored ?? defaultSetup(SPECS[specId]));
  if (!stored) { setup.trans.tcs = settings.tuning.tcs; setup.trans.esc = settings.tuning.esc; } // mantém o que já estava no menu
  settings.tuning.tcs = setup.trans.tcs; // o menu mostra as assistências do veículo ativo
  settings.tuning.esc = setup.trans.esc;
  const first = await buildPlayer(specId, setup);
  let spec: VehicleSpec = first.tuned;
  let rig: CarRig = first.nr;
  let vehicle: Vehicle = first.nv;
  let look: CarLook = first.nl;
  settings.driveMode ??= 'sport';
  settings.manualGearbox ??= false;
  vehicle.mode = settings.driveMode;
  vehicle.pt.manual = settings.manualGearbox;
  r.scene.add(rig.root);
  // início (temporário, por pedido): na rodovia do mundo aberto, cercado de montanhas.
  // ?pista=1 → pista de testes; ?cidade=1 → última posição segura salva (ou a cidade)
  const qs = new URLSearchParams(location.search);
  const sp = save.data.safePosition;
  const ws = open.w.spawn;
  if (qs.has('pista')) vehicle.spawn(TRACK_SPAWN.x, 0.9, TRACK_SPAWN.z, TRACK_SPAWN.yaw);
  else if (qs.has('cidade')) { if (sp) vehicle.spawn(sp.x, sp.y + 0.6, sp.z, sp.yaw); else vehicle.spawn(SPAWN.x, groundHeight(SPAWN.x, SPAWN.z) + 0.9, SPAWN.z, SPAWN.yaw); }
  else vehicle.spawn(ws.x, open.heightAt(ws.x, ws.z) + 1.1, ws.z, ws.yaw);
  progress(0.7, 'Carregando setores ao redor…');
  open.prime(vehicle.pos.x - Math.sin(ws.yaw) * 8, vehicle.pos.z - Math.cos(ws.yaw) * 8, vehicle.pos.x, vehicle.pos.z);

  progress(0.85, 'Gerando trânsito…');
  const graph = new RoadGraph();
  const signals = new Signals(city.signals, city.lamps);
  const traffic = new Traffic(physics, graph, signals);
  await traffic.spawn(assets, city.plates, preset.trafficCount, preset.parkedCount, () => vehicle.pos);
  r.scene.add(traffic.group);
  physics.world.step(physics.events); // assenta os corpos
  traffic.syncParked();

  // efeitos de pneu (fumaça, poeira, spray, detritos, marcas) dirigidos pela física
  const fx = new TireFx(vehicle, 0.14);
  fx.particleScale = settings.quality === 'baixo' ? 0.4 : settings.quality === 'medio' ? 0.7 : 1;
  r.scene.add(fx.group);
  const cam = new ChaseCamera(innerWidth / innerHeight, 9000); // mundo aberto: montanhas no horizonte
  cam.mode = settings.cameraMode === 'interna' ? 'perto' : settings.cameraMode;
  cam.motion = settings.cameraMotion;
  r.setCamera(cam.camera);
  r.resize();
  window.addEventListener('resize', () => r.resize());

  const input = new Input();
  const audio = new AudioEngine();
  audio.volume = settings.masterVolume;
  const hud = new Hud(app);
  hud.minimap.setWorld(open.map, 2000, open.w.pois);
  const mapView = el('div', 'mapview', '<canvas width="1400" height="1400"></canvas>');
  app.appendChild(mapView);
  const mapCanvas = mapView.querySelector('canvas')!;
  if (assets.missing.length || rig.temporary) {
    const uniq = [...new Set(assets.missing.map((m) => m.split('/')[0]))];
    app.appendChild(el('div', 'badge-temp panel', `⚠ Recursos ausentes (fallback temporário): ${uniq.slice(0, 6).join(', ')}${uniq.length > 6 ? '…' : ''}`));
  }

  let paused = false;
  const menu = new Menu(app, settings, {
    resume: () => setPaused(false),
    reposition: () => reposition(),
    gotoTrack: () => { vehicle.spawn(TRACK_SPAWN.x, 0.9, TRACK_SPAWN.z, TRACK_SPAWN.yaw); cam.snap(); hud.toast('Pista de testes: reta à direita (sentido norte), slalom à esquerda, lombadas, rampa e círculo de derrapagem'); },
    settingsChanged: (s, reload) => {
      vehicle.mode = s.driveMode;
      vehicle.pt.manual = s.manualGearbox;
      cam.motion = s.cameraMotion;
      audio.setVolume(s.masterVolume);
      // TCS/ESC do menu valem para o veículo ativo (mesmo valor da garagem)
      setup.trans.tcs = s.tuning.tcs;
      setup.trans.esc = s.tuning.esc;
      store.setCurrent(specId, setup);
      vehicle.tuning = drivingTuning(setup);
      save.markDirty();
      if (reload) void save.flush(true).then(() => location.reload());
    },
    exportSave: () => save.exportJson(),
    importSave: async (t) => { await save.importJson(t); location.reload(); },
    resetSave: async () => { await save.reset(); location.reload(); },
    storageInfo: () => `${save.storageKind}${save.persistent ? '' : ' — NÃO persistente'}`,
    credits: () => creditsHtml(assets, city.kenneyUsed.length, audio.engineMode),
  });

  function setPaused(p: boolean) {
    paused = p;
    loop.paused = p;
    menu.toggle(p);
    input.enabled = !p;
    audio.suspend(p);
    if (p) void save.flush();
  }

  // ---------- garagem (tecla B) ----------
  let garagePrev = { input: true, paused: false };
  const garage = new Garage(app, r.renderer, assets, store, {
    specs: SPECS,
    available: modelOk,
    buildRig: makeRig,
    activeSpec: () => specId,
    toast: (m, ms) => hud.toast(m, ms),
    onToggle: (o) => {
      app.classList.toggle('garage-open', o);
      if (o) {
        garagePrev = { input: input.enabled, paused: loop.paused };
        loop.paused = true; // simulação parada
        input.enabled = false; // controles do carro bloqueados
        audio.suspend(true);
      } else {
        loop.paused = garagePrev.paused;
        input.enabled = garagePrev.input;
        audio.suspend(garagePrev.paused);
        r.setCamera(cam.camera);
        r.resize();
        cam.snap();
      }
    },
    apply: async (id, st) => {
      // troca/reconstrói o carro na mesma posição, sem recarregar a página
      // carro assentado na pista: mantém posição e velocidade; capotado/no ar/fora de estrada íngreme: vai para a via mais próxima
      const pos = vehicle.pos.clone(), f = vehicle.forward, lv = vehicle.body.linvel();
      let yaw = Math.atan2(f.x, f.z);
      let vel = { x: lv.x, y: 0, z: lv.z };
      const hit = physics.ray(pos.x, pos.y + 2, pos.z, 0, -1, 0, 12, vehicle.body);
      let groundY = hit ? pos.y + 2 - hit.distance : NaN;
      if (!(vehicle.allGrounded && vehicle.up.y > 0.9) || !Number.isFinite(groundY)) {
        const wr = open.nearestRoad(pos.x, pos.z);
        open.prime(wr.x, wr.z, wr.x, wr.z);
        pos.set(wr.x, wr.y, wr.z); groundY = wr.y; yaw = wr.yaw; vel = { x: 0, y: 0, z: 0 };
      }
      const b = await buildPlayer(id, st);
      const mode = vehicle.mode, manual = vehicle.pt.manual, lights = vehicle.lightsOn;
      r.scene.remove(rig.root);
      look.dispose();
      vehicle.dispose();
      specId = id; setup = structuredClone(st);
      spec = b.tuned; rig = b.nr; vehicle = b.nv; look = b.nl;
      vehicle.mode = mode; vehicle.pt.manual = manual; vehicle.lightsOn = lights;
      vehicle.spawn(pos.x, groundY + 1.0, pos.z, yaw);
      vehicle.body.setLinvel(vel, true);
      r.scene.add(rig.root);
      fx.vehicle = vehicle;
      lastShift = vehicle.pt.shifted;
      settings.tuning.tcs = st.trans.tcs;
      settings.tuning.esc = st.trans.esc;
      void audio.setProfile(spec.engine.profile);
      save.markDirty();
      (window as unknown as { __pd: Record<string, unknown> }).__pd = { ...(window as unknown as { __pd: Record<string, unknown> }).__pd, vehicle, rig, spec, look, setup };
    },
  });

  function reposition() {
    // mundo aberto: volta para a estrada mais próxima (faixa da direita)
    const wr = open.nearestRoad(vehicle.pos.x, vehicle.pos.z);
    const inCity = open.inCity(vehicle.pos.x, vehicle.pos.z);
    const n = graph.nearest(vehicle.pos.x, vehicle.pos.z);
    if (!inCity || !n || n.d > 60) {
      open.prime(wr.x, wr.z, wr.x, wr.z);
      vehicle.spawn(wr.x, wr.y + 1.0, wr.z, wr.yaw);
      cam.snap();
      hud.toast('Veículo reposicionado na estrada');
      return;
    }
    const pos = new THREE.Vector3(), dir = new THREE.Vector3();
    graph.sample(n.piece, n.s, pos, dir);
    vehicle.spawn(pos.x, 0.9, pos.z, Math.atan2(dir.x, dir.z));
    cam.snap();
    hud.toast('Veículo reposicionado na via');
  }

  input.on('pause', () => { if (garage.isOpen) garage.requestClose(); else setPaused(!paused); });
  input.on('garage', () => { if (garage.isOpen) garage.requestClose(); else if (!paused) void garage.open(); });
  input.on('camera', () => {
    const i = ChaseCamera.MODES.indexOf(cam.mode);
    cam.mode = ChaseCamera.MODES[(i + 1) % ChaseCamera.MODES.length];
    settings.cameraMode = cam.mode;
    save.markDirty();
    hud.toast(`Câmera: ${ChaseCamera.label(cam.mode)}${cam.mode === 'capo' ? ' • primeira pessoa indisponível (modelo sem interior)' : ''}`);
  });
  input.on('lights', () => { vehicle.lightsOn = !vehicle.lightsOn; hud.toast(vehicle.lightsOn ? 'Faróis ligados' : 'Faróis desligados', 1400); });
  input.on('reset', () => reposition());
  input.on('map', () => mapView.classList.toggle('show'));
  input.on('phone', () => hud.toast('Celular virtual (PRO MOBILITY, MAPAS, BANCO) chega na Fase 2'));
  // setas: Q = esquerda, E = direita (repetir desliga; cancelam sozinhas após uma conversão)
  let blink = 0, blinkT = 0, blinkOn = false, blinkTurn = 0;
  const setBlink = (d: number) => { blink = blink === d ? 0 : d; blinkT = 0; blinkOn = blink !== 0; blinkTurn = 0; audio.tick(blinkOn); };
  input.on('blinkLeft', () => setBlink(-1));
  input.on('blinkRight', () => setBlink(1));
  input.on('shiftUp', () => { if (!vehicle.pt.manual) setManual(true); vehicle.pt.requestShift(1); });
  input.on('shiftDown', () => { if (!vehicle.pt.manual) setManual(true); vehicle.pt.requestShift(-1); });
  input.on('gearbox', () => setManual(!vehicle.pt.manual));
  input.on('driveMode', () => {
    const order: DriveMode[] = ['comfort', 'sport', 'race'];
    vehicle.mode = order[(order.indexOf(vehicle.mode) + 1) % order.length];
    settings.driveMode = vehicle.mode;
    save.markDirty();
    hud.toast(`Modo ${DRIVE_MODES[vehicle.mode].label}`, 1600);
  });
  function setManual(on: boolean) {
    vehicle.pt.manual = on;
    settings.manualGearbox = on;
    save.markDirty();
    hud.toast(on ? 'Câmbio MANUAL — Shift sobe, Ctrl reduz (T volta ao automático)' : 'Câmbio AUTOMÁTICO', 2200);
  }
  input.on('telemetry', () => { settings.showTelemetry = !settings.showTelemetry; hud.telemetry.classList.toggle('show', settings.showTelemetry); });
  hud.telemetry.classList.toggle('show', settings.showTelemetry);
  const testMode = new URLSearchParams(location.search).has('teste'); // testes automatizados: sem pausa automática
  document.addEventListener('visibilitychange', () => { if (document.hidden) { void save.flush(); if (!paused && !testMode && !garage.isOpen) setPaused(true); } });
  window.addEventListener('pagehide', () => void save.flush());

  // ---------- simulação ----------
  let lastShift = vehicle.pt.shifted;
  let safeTimer = 0, saveTimer = 0, streetTimer = 0, impactCooldown = 0;
  let street = '';
  let lastImpact = 0;
  const lastLv = { x: 0, z: 0 };
  const stats = { collisions: 0 };
  const step = (dt: number) => {
    const cmd = input.read(dt);
    vehicle.step(dt, cmd);
    traffic.step(dt, vehicle.pos, vehicle.velocity);
    physics.step();
    // impacto = variação brusca de velocidade horizontal com contato físico (a força de contato do Rapier
    // dispara até em toques leves; a variação de velocidade reflete a severidade real)
    impactCooldown -= dt;
    const lvNow = vehicle.body.linvel();
    const dvh = Math.hypot(lvNow.x - lastLv.x, lvNow.z - lastLv.z);
    lastLv.x = lvNow.x; lastLv.z = lvNow.z;
    const touching = physics.impacts.some((im) => vehicle.colliderHandles.has(im.handle1) || vehicle.colliderHandles.has(im.handle2));
    if (touching && dvh > 0.22 && impactCooldown <= 0) {
      const sev = Math.min(1, dvh / 4); // 0..1
      audio.impact(sev * 60000);
      cam.impact(sev * 40000);
      stats.collisions++;
      lastImpact = dvh;
      impactCooldown = 0.25;
    }
    if (vehicle.pt.shifted !== lastShift) { audio.shift(); lastShift = vehicle.pt.shifted; }
    audio.setHorn(cmd.horn);
    // progressão real: distância percorrida
    save.data.progression.distanceKm = (save.data.progression.distanceKm ?? 0) + (vehicle.velocity.length() * dt) / 1000;
    safeTimer += dt;
    if (safeTimer > 3) {
      safeTimer = 0;
      if (vehicle.allGrounded && vehicle.up.y > 0.97 && Math.abs(vehicle.speed) < 25) {
        const f = vehicle.forward;
        save.data.safePosition = { x: vehicle.pos.x, y: vehicle.pos.y, z: vehicle.pos.z, yaw: Math.atan2(f.x, f.z) };
      }
      save.markDirty();
    }
    saveTimer += dt;
    if (saveTimer > 15) { saveTimer = 0; void save.flush(); }
    if (vehicle.flipped > 6) reposition();
    // borda do mundo (atrás do anel de montanhas): volta à estrada mais próxima
    if (Math.abs(vehicle.pos.x) > 1985 || Math.abs(vehicle.pos.z) > 1985 || vehicle.pos.y < -60) reposition();
  };

  const rp = new THREE.Vector3(), rq = new THREE.Quaternion();
  let lampTimer = 0;
  const render = (alpha: number, frameDt: number) => {
    if (garage.isOpen) { garage.frame(); return; }
    vehicle.renderTransform(alpha, rp, rq);
    rig.root.position.copy(rp);
    rig.root.quaternion.copy(rq);
    vehicle.wheels.forEach((w, i) => rig.updateWheel(i, w.local.x, w.local.y - w.rest + w.compression, w.local.z, w.steer, w.spin));
    rig.setLights(vehicle.brake > 0.05 && vehicle.speedAbs > 0.1, vehicle.lightsOn, vehicle.gear === -1);
    if (blink !== 0) {
      blinkT += frameDt;
      const on = blinkT % 0.72 < 0.36;
      if (on !== blinkOn) { blinkOn = on; audio.tick(on); }
      blinkTurn += vehicle.yawRate * frameDt;
      if (Math.abs(blinkTurn) > 0.6 && Math.abs(vehicle.steer) < 0.15) { blink = 0; blinkOn = false; audio.tick(false); }
    }
    rig.setIndicators(blink === -1 && blinkOn, blink === 1 && blinkOn);
    hud.setBlinkers(blink === -1 && blinkOn, blink === 1 && blinkOn);
    traffic.render(alpha, false);
    lampTimer -= frameDt;
    if (lampTimer <= 0) { signals.updateLamps(); lampTimer = 0.2; }
    open.update(frameDt, cam.camera.position, vehicle.pos);
    const tfx = fx.update(frameDt, cam.camera, r.renderer.domElement.height);
    cam.update(frameDt, { pos: rp, quat: rq, velocity: vehicle.velocity, speed: vehicle.speed, longG: vehicle.longG, lateralG: vehicle.lateralG, yawRate: vehicle.yawRate, reversing: vehicle.gear === -1, bump: vehicle.bump, slip: vehicle.speedAbs > 5 && vehicle.gear !== -1 ? vehicle.beta * tfx.drift : 0 }, physics, vehicle.body);
    track.syncCones();
    r.followShadow(rp);
    const surf = vehicle.wheels[2].surface;
    audio.update({
      rpm: vehicle.rpm, redline: spec.engine.redline, idle: spec.engine.idle, throttle: vehicle.throttle, load: vehicle.load, limiter: vehicle.limiter,
      cylinders: spec.engine.cylinders, speed: vehicle.speed, skid: vehicle.skidAmount, surface: surf.audio, grounded: vehicle.grounded,
      boost: vehicle.pt.boost, turbo: !!spec.engine.turbo, bump: vehicle.bump, engineVolume: settings.tuning.engineVolume ?? 1,
      tire: { squeal: tfx.squeal, lock: tfx.lock, spin: tfx.spinAudio, abs: tfx.abs, wet: tfx.wet, offroad: tfx.offroad, offroadKind: tfx.offroadKind, recovery: tfx.recovery },
    }, frameDt);
    streetTimer -= frameDt;
    if (streetTimer <= 0) {
      streetTimer = 0.5;
      const n = graph.nearest(vehicle.pos.x, vehicle.pos.z);
      const ws = open.street(rp.x, rp.z);
      street = rp.x >= -222 && rp.x <= -176 && Math.abs(rp.z) <= 152 ? 'Pista de testes' : ws ?? (n && n.d < 14 && n.piece.edge ? n.piece.edge.name : 'Fora da via');
    }
    hud.update({
      kmh: vehicle.kmh, rpm: vehicle.rpm, redline: spec.engine.redline, limiter: vehicle.limiter, gear: vehicle.gear, shifting: vehicle.shiftTimer > 0,
      gearLabel: vehicle.pt.gearLabel(), mode: DRIVE_MODES[vehicle.mode].label, abs: vehicle.absActive, boost: vehicle.pt.boost, turbo: !!spec.engine.turbo,
      money: save.data.money, street, district: open.district(rp.x, rp.z), esc: vehicle.escActive, tcs: vehicle.tcsActive, handbrake: vehicle.handbrake, lights: vehicle.lightsOn,
      flipped: vehicle.flipped > 1.5,
    });
    const f = vehicle.forward;
    hud.minimap.draw(rp.x, rp.z, f.x, f.z, vehicle.kmh, traffic.npcs.map((n) => n.pos));
    if (mapView.classList.contains('show')) hud.minimap.drawFull(mapCanvas, rp.x, rp.z, f.x, f.z);
    r.render();
    r.dynamicResolution(loop.frameMs, settings.dynamicResolution, frameDt);
    if (settings.showTelemetry) hud.telemetry.textContent = telemetry();
  };

  const telemetry = () => {
    const i = r.info();
    const mem = (performance as unknown as { memory?: { usedJSHeapSize: number } }).memory;
    const w = vehicle.wheels;
    const ptn = vehicle.pt;
    const cv = (ptn.powerKw * 1.3596).toFixed(0);
    const tfxS = fx.state;
    return [
      `FPS ${(1000 / loop.frameMs).toFixed(0)}  quadro ${loop.frameMs.toFixed(1)} ms  física ${loop.physicsMs.toFixed(2)} ms  draw calls ${i.calls}  tri ${(i.triangles / 1000).toFixed(0)}k`,
      mem ? `heap JS ${(mem.usedJSHeapSize / 1048576).toFixed(0)} MB  pixel ratio ${r.pixelRatio.toFixed(2)}` : `pixel ratio ${r.pixelRatio.toFixed(2)}`,
      `vel ${vehicle.kmh.toFixed(1)} km/h  RPM ${vehicle.rpm.toFixed(0)}  marcha ${ptn.gearLabel()}  modo ${DRIVE_MODES[vehicle.mode].label}  embreagem ${ptn.clutch}`,
      `torque ${ptn.engineTorque.toFixed(0)} N·m  potência ${cv} cv  turbo ${(ptn.boost * 100).toFixed(0)}%  força nas rodas ${(vehicle.wheelForce / 1000).toFixed(1)} kN`,
      `acel ${vehicle.throttle.toFixed(2)} (efetivo ${ptn.throttle.toFixed(2)})  freio ${vehicle.brake.toFixed(2)}  direção ${vehicle.steer.toFixed(2)} (${THREE.MathUtils.radToDeg(vehicle.steerAngle).toFixed(1)}°)`,
      `G long ${vehicle.longG.toFixed(2)}  G lat ${vehicle.lateralG.toFixed(2)}  guinada ${vehicle.yawRate.toFixed(2)} rad/s`,
      `curso (mm)  FE ${(w[0].compression * 1000).toFixed(0)}  FD ${(w[1].compression * 1000).toFixed(0)}  TE ${(w[2].compression * 1000).toFixed(0)}  TD ${(w[3].compression * 1000).toFixed(0)}`,
      `contato  ${w.map((x) => (x.grounded ? '●' : '○')).join(' ')}   carga (N) ${w.map((x) => x.load.toFixed(0)).join(' / ')}`,
      `desliz. long κ  ${w.map((x) => x.slipRatio.toFixed(2)).join(' / ')}`,
      `ângulo deriva  ${w.map((x) => THREE.MathUtils.radToDeg(x.slipLat).toFixed(1) + '°').join(' / ')}`,
      `ABS ${vehicle.absActive ? 'atuando' : '—'}  ESC ${vehicle.escActive.toFixed(2)}  TCS ${vehicle.tcsActive.toFixed(2)}  superfície ${w[0].surface.label}`,
      `colisões ${stats.collisions} (último Δv ${lastImpact.toFixed(1)} m/s)  NPCs ${traffic.npcs.length}  áudio: ${audio.engineMode}`,
      '── EFEITOS DE PNEU ── (FE / FD / TE / TD)',
      `slip angle   ${w.map((x) => THREE.MathUtils.radToDeg(x.slipLat).toFixed(1).padStart(6) + '°').join(' ')}`,
      `slip ratio   ${w.map((x) => x.slipRatio.toFixed(2).padStart(7)).join(' ')}`,
      `roda km/h    ${w.map((x) => (x.wheelSpeed * 3.6).toFixed(0).padStart(7)).join(' ')}   carro ${(vehicle.velocity.length() * 3.6).toFixed(0)} km/h`,
      `desliz. m/s  ${w.map((x) => x.slideV.toFixed(1).padStart(7)).join(' ')}   (sN ${w.map((x) => x.sN.toFixed(2)).join('/')})`,
      `efeito       ${tfxS.wheels.map((x) => (x.kind === 'nenhum' ? '—' : x.kind + ' ' + x.e.toFixed(2)).padStart(14)).join('')}`,
      `superfície   ${w.map((x) => x.surface.label).join(' / ')}`,
      `drift ${tfxS.drift.toFixed(2)} (${DRIFT_LABEL[tfxS.driftLevel]}, deriva ${THREE.MathUtils.radToDeg(vehicle.beta).toFixed(1)}°)  frenagem ${tfxS.brakeSkid.toFixed(2)}  patinada ${tfxS.spin.toFixed(2)}  ABS ${tfxS.abs ? 'pulsando' : '—'}`,
      `partículas ${fx.particles}  marcas ${fx.marks.segments}`,
      `mundo: setores LOD0/1/2/longe ${open.terrain.stats.lod.join('/')}  colisores terreno ${open.terrain.stats.colliders}  sob demanda ${open.stream.activeCount}/${open.stream.total}  árvores ${open.terrain.stats.trees}  geração ${open.terrain.stats.buildMs.toFixed(1)} ms/quadro  altitude ${vehicle.pos.y.toFixed(0)} m  carregamento do mundo ${(worldLoadMs / 1000).toFixed(2)} s`,
    ].join('\n');
  };

  const loop = new FixedLoop(step, render, PHYSICS_HZ);
  // primeira renderização atrás da tela inicial
  render(1, 1 / 60);
  progress(1, `Pronto em ${((performance.now() - t0) / 1000).toFixed(1)} s`);
  const go = start.querySelector('.go') as HTMLElement;
  go.classList.add('show');
  go.addEventListener('click', async () => {
    await audio.init(spec.engine.profile).catch((e) => console.warn('[áudio]', e));
    start.classList.add('hide');
    loop.start();
    hud.toast(`Bem-vindo ao PRO DRIVE • ${spec.name}`);
  }, { once: true });

  // gancho de depuração/testes automatizados
  (window as unknown as Record<string, unknown>).__pd = { open, worldLoadMs, fx, vehicle, traffic, r, cam, save, graph, physics, loop, assets, city, rig, step, render, spec, loadMs: performance.now() - t0, stats, garage, store, look, setup, SPECS };
}

function creditsHtml(assets: Assets, used: number, engineMode: string) {
  const m = assets.manifest;
  const lines: string[] = ['<b>PRO DRIVE — City Life Simulator</b> • protótipo experimental (Fase 1).', 'Todos os nomes de ruas, empresas e marcas são fictícios.', ''];
  if (m) {
    for (const [k, v] of Object.entries(m.kenney)) lines.push(`• ${k} — ${v.author} — ${v.license} — <a href="${v.source}" target="_blank">${v.source}</a>`);
    for (const [k, v] of Object.entries(m.textures)) lines.push(`• textura ${k}: ${v.name} — ${v.authors.join(', ')} — ${v.license} — <a href="${v.source}" target="_blank">Poly Haven</a>`);
    if (m.hdri) lines.push(`• HDRI: ${m.hdri.name} — ${m.hdri.license} — <a href="${m.hdri.source}" target="_blank">Poly Haven</a>`);
  } else lines.push('Manifesto ausente: rode <code>npm run assets</code>.');
  lines.push('', `Modelos Kenney em uso: ${used}. Motor físico: Rapier (Apache-2.0). Renderização: Three.js (MIT).`);
  lines.push(`Áudio do motor: ${engineMode}.`);
  if (assets.missing.length) lines.push('', `<span style="color:#ffd166">Ausentes/temporários: ${[...new Set(assets.missing)].join(', ')}</span>`);
  return lines.join('<br>');
}

boot().catch((e) => {
  console.error(e);
  status.textContent = `Erro ao iniciar: ${(e as Error).message}`;
  status.style.color = '#ff8a6a';
});
