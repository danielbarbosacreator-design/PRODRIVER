import * as THREE from 'three';
import { QUALITY, PHYSICS_HZ, type GameSettings } from './core/config';
import { FixedLoop } from './core/loop';
import { Input } from './core/input';
import { SaveManager } from './persistence/save';
import { Physics } from './physics/physics';
import { SURFACES } from './physics/surfaces';
import { Assets } from './assets/assets';
import { Renderer } from './render/renderer';
import { createMaterials } from './world/materials';
import { buildGround } from './world/ground';
import { buildCity } from './world/city';
import { SPAWN, surfaceAt, groundHeight } from './world/layout';
import { RoadGraph } from './traffic/roadGraph';
import { Signals, Traffic } from './traffic/traffic';
import { SPECS } from './vehicle/spec';
import { Vehicle } from './vehicle/vehicle';
import { buildCarRig } from './vehicle/carVisual';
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
  progress(0.38, 'Iluminação HDRI…');
  r.setEnvironment(await assets.loadHdri(settings.quality === 'ultra' ? '2k' : '1k'));
  const mats = createMaterials(assets);

  progress(0.45, 'Construindo ruas e terreno…');
  const ground = buildGround(physics, mats);
  r.scene.add(ground.group);
  progress(0.55, 'Construindo bairro…');
  const city = await buildCity(assets, physics, mats, preset.propDensity);
  r.scene.add(city.group);

  progress(0.75, 'Preparando veículo…');
  const owned = save.data.vehicles.find((v) => v.id === save.data.activeVehicleId)!;
  // ?carro=suv carrega o veículo de teste sem alterar o save
  const testCar = new URLSearchParams(location.search).get('carro');
  const spec = testCar === 'suv' ? SPECS['suv-esportivo'] : SPECS[owned.specId];
  const rig = await buildCarRig(assets, spec.modelFile, spec.length, spec.modelYaw, undefined, spec.modelUrl);
  const near = (v: number, ref: number) => THREE.MathUtils.clamp(v, ref * 0.85, ref * 1.15);
  const geom = rig.temporary ? undefined : {
    radius: near(rig.wheelRadius, spec.wheelRadius),
    track: near(rig.track, spec.track),
    wheelbase: near(rig.wheelbase, spec.wheelbase),
  };
  const vehicle = new Vehicle(physics, spec, settings.tuning, surfaceAt, geom);
  rig.alignToCom(spec.comHeight, vehicle.wheels[0].local.z);
  rig.addLightsAndPlates(city.plates, owned.plate);
  rig.addHeadlightSpot();
  r.scene.add(rig.root);
  const sp = save.data.safePosition;
  if (sp) vehicle.spawn(sp.x, sp.y + 0.6, sp.z, sp.yaw);
  else vehicle.spawn(SPAWN.x, groundHeight(SPAWN.x, SPAWN.z) + 0.9, SPAWN.z, SPAWN.yaw);

  progress(0.85, 'Gerando trânsito…');
  const graph = new RoadGraph();
  const signals = new Signals(city.signals, city.lamps);
  const traffic = new Traffic(physics, graph, signals);
  await traffic.spawn(assets, city.plates, preset.trafficCount, preset.parkedCount, () => vehicle.pos);
  r.scene.add(traffic.group);
  physics.world.step(physics.events); // assenta os corpos
  traffic.syncParked();

  const cam = new ChaseCamera(innerWidth / innerHeight, preset.farClip);
  cam.mode = settings.cameraMode === 'interna' ? 'perto' : settings.cameraMode;
  cam.motion = settings.cameraMotion;
  r.setCamera(cam.camera);
  r.resize();
  window.addEventListener('resize', () => r.resize());

  const input = new Input();
  const audio = new AudioEngine();
  audio.volume = settings.masterVolume;
  const hud = new Hud(app);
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
    settingsChanged: (s, reload) => {
      cam.motion = s.cameraMotion;
      audio.setVolume(s.masterVolume);
      vehicle.tuning = s.tuning;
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

  function reposition() {
    const n = graph.nearest(vehicle.pos.x, vehicle.pos.z);
    if (!n) return;
    const pos = new THREE.Vector3(), dir = new THREE.Vector3();
    graph.sample(n.piece, n.s, pos, dir);
    vehicle.spawn(pos.x, 0.9, pos.z, Math.atan2(dir.x, dir.z));
    cam.snap();
    hud.toast('Veículo reposicionado na via');
  }

  input.on('pause', () => setPaused(!paused));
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
  input.on('interact', () => hud.toast('Nada para interagir aqui (missões na Fase 2)', 1800));
  input.on('telemetry', () => { settings.showTelemetry = !settings.showTelemetry; hud.telemetry.classList.toggle('show', settings.showTelemetry); });
  hud.telemetry.classList.toggle('show', settings.showTelemetry);
  const testMode = new URLSearchParams(location.search).has('teste'); // testes automatizados: sem pausa automática
  document.addEventListener('visibilitychange', () => { if (document.hidden) { void save.flush(); if (!paused && !testMode) setPaused(true); } });
  window.addEventListener('pagehide', () => void save.flush());

  // ---------- simulação ----------
  let lastGear = vehicle.gear;
  let safeTimer = 0, saveTimer = 0, streetTimer = 0, impactCooldown = 0;
  let street = '';
  let lastImpact = 0;
  const stats = { collisions: 0 };
  const step = (dt: number) => {
    const cmd = input.read(dt);
    vehicle.step(dt, cmd);
    traffic.step(dt, vehicle.pos, vehicle.velocity);
    physics.step();
    impactCooldown -= dt;
    for (const im of physics.impacts) {
      if (!vehicle.colliderHandles.has(im.handle1) && !vehicle.colliderHandles.has(im.handle2)) continue;
      if (impactCooldown <= 0 && im.force > 4000) {
        audio.impact(im.force);
        cam.impact(im.force);
        stats.collisions++;
        lastImpact = im.force;
        impactCooldown = 0.25;
      }
    }
    if (vehicle.gear !== lastGear) { audio.shift(); lastGear = vehicle.gear; }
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
  };

  const rp = new THREE.Vector3(), rq = new THREE.Quaternion();
  let lampTimer = 0;
  const render = (alpha: number, frameDt: number) => {
    vehicle.renderTransform(alpha, rp, rq);
    rig.root.position.copy(rp);
    rig.root.quaternion.copy(rq);
    const rest = spec.suspension.restLength;
    vehicle.wheels.forEach((w, i) => rig.updateWheel(i, w.local.x, w.local.y - rest + w.compression, w.local.z, w.steer, w.spin));
    rig.setLights(vehicle.brake > 0.05 && vehicle.speedAbs > 0.1, vehicle.lightsOn, vehicle.gear === -1);
    traffic.render(alpha, false);
    lampTimer -= frameDt;
    if (lampTimer <= 0) { signals.updateLamps(); lampTimer = 0.2; }
    cam.update(frameDt, { pos: rp, quat: rq, velocity: vehicle.velocity, speed: vehicle.speed, longG: vehicle.longG, lateralG: vehicle.lateralG, yawRate: vehicle.yawRate, reversing: vehicle.gear === -1 }, physics, vehicle.body);
    r.followShadow(rp);
    const surf = vehicle.wheels[2].surface;
    audio.update({
      rpm: vehicle.rpm, redline: spec.engine.redline, idle: spec.engine.idle, throttle: vehicle.throttle, load: vehicle.load, limiter: vehicle.limiter,
      cylinders: spec.engine.cylinders, speed: vehicle.speed, skid: vehicle.skidAmount, surface: surf.audio, grounded: vehicle.grounded,
    }, frameDt);
    streetTimer -= frameDt;
    if (streetTimer <= 0) {
      streetTimer = 0.5;
      const n = graph.nearest(vehicle.pos.x, vehicle.pos.z);
      street = n && n.d < 14 && n.piece.edge ? n.piece.edge.name : 'Fora da via';
    }
    hud.update({
      kmh: vehicle.kmh, rpm: vehicle.rpm, redline: spec.engine.redline, limiter: vehicle.limiter, gear: vehicle.gear, shifting: vehicle.shiftTimer > 0,
      money: save.data.money, street, surface: SURFACES[surf.id].label, esc: vehicle.escActive, tcs: vehicle.tcsActive, handbrake: vehicle.handbrake, lights: vehicle.lightsOn,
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
    return [
      `FPS ${(1000 / loop.frameMs).toFixed(0)}  quadro ${loop.frameMs.toFixed(1)} ms  física ${loop.physicsMs.toFixed(2)} ms`,
      `draw calls ${i.calls}  triângulos ${(i.triangles / 1000).toFixed(0)}k  pixel ratio ${r.pixelRatio.toFixed(2)}`,
      `geometrias ${i.geometries}  texturas ${i.textures}  programas ${i.programs}`,
      mem ? `heap JS ${(mem.usedJSHeapSize / 1048576).toFixed(0)} MB` : 'heap JS n/d (navegador não expõe)',
      `vel ${vehicle.kmh.toFixed(1)} km/h  rpm ${vehicle.rpm.toFixed(0)}  marcha ${vehicle.gear === -1 ? 'R' : vehicle.gear}`,
      `acel ${vehicle.throttle.toFixed(2)}  freio ${vehicle.brake.toFixed(2)}  direção ${vehicle.steer.toFixed(2)} (${THREE.MathUtils.radToDeg(vehicle.steerAngle).toFixed(1)}°)`,
      `G long ${vehicle.longG.toFixed(2)}  G lat ${vehicle.lateralG.toFixed(2)}  guinada ${vehicle.yawRate.toFixed(2)} rad/s`,
      `carga  FE ${w[0].load.toFixed(0)}  FD ${w[1].load.toFixed(0)}  TE ${w[2].load.toFixed(0)}  TD ${w[3].load.toFixed(0)} N`,
      `deriva FE ${THREE.MathUtils.radToDeg(w[0].slipLat).toFixed(1)}°  TE ${THREE.MathUtils.radToDeg(w[2].slipLat).toFixed(1)}°  patinação ${vehicle.wheelspin.toFixed(2)}`,
      `ESC ${vehicle.escActive.toFixed(2)}  TCS ${vehicle.tcsActive.toFixed(2)}  superfície ${w[0].surface.label}`,
      `colisões ${stats.collisions} (último ${(lastImpact / 1000).toFixed(1)} kN)  NPCs ${traffic.npcs.length}  estacionados ${traffic.parked.length}`,
      `áudio motor: ${audio.engineMode}  instâncias ${city.stats.instances}  colisores ${city.stats.colliders}`,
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
  (window as unknown as Record<string, unknown>).__pd = { vehicle, traffic, r, cam, save, graph, physics, loop, assets, city, rig, step, render, spec, loadMs: performance.now() - t0, stats };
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
