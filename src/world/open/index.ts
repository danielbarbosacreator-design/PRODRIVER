import * as THREE from 'three';
import type { Physics } from '../../physics/physics';
import type { Materials } from '../materials';
import type { SurfaceId } from '../../physics/surfaces';
import { buildWorld, worldHeight, worldSurface, worldDistrict, worldStreet, nearestRoadPose, inOldMap, type World } from './world';
import { OpenTerrain } from './terrain';
import { buildRoads, buildWater, buildFeatures, buildHorizon, worldMapCanvas, setStreamer } from './scenery';
import { ColliderStreamer } from './stream';

/** Mundo aberto completo (4 × 4 km): terreno em setores, estradas, água, pontos de interesse e horizonte. */
export class OpenWorld {
  readonly group = new THREE.Group();
  readonly w: World;
  readonly terrain: OpenTerrain;
  readonly map: HTMLCanvasElement;
  readonly stream: ColliderStreamer;
  private waterUpdate: (dt: number) => void;
  stats = { worldMs: 0, terrainMs: 0, roadsMs: 0, featuresMs: 0, mapMs: 0, roadColliders: 0 };

  constructor(physics: Physics, mats: Materials) {
    let t = performance.now();
    this.w = buildWorld();
    this.stats.worldMs = performance.now() - t;
    t = performance.now();
    this.stream = new ColliderStreamer(physics);
    setStreamer(this.stream);
    this.terrain = new OpenTerrain(physics, mats, this.stream);
    this.group.add(this.terrain.group);
    this.stats.terrainMs = performance.now() - t;
    t = performance.now();
    const roads = buildRoads(this.w, mats, physics);
    this.group.add(roads.group);
    this.stats.roadColliders = roads.colliders;
    const water = buildWater(this.w);
    this.group.add(water.group);
    this.waterUpdate = water.update;
    this.stats.roadsMs = performance.now() - t;
    t = performance.now();
    this.group.add(buildFeatures(this.w, mats, physics));
    this.group.add(buildHorizon());
    // limites do mundo: anel de montanhas; além dele o carro volta à estrada (sem muros gigantes na física)
    this.stats.featuresMs = performance.now() - t;
    t = performance.now();
    this.map = worldMapCanvas(this.w, this.terrain.farHeights, this.terrain.farN, this.terrain.farStep);
    this.stats.mapMs = performance.now() - t;
  }

  /** Carrega os setores ao redor de um ponto (início do jogo / reposicionamento) sem orçamento de tempo. */
  prime(camX: number, camZ: number, carX: number, carZ: number) {
    this.terrain.update(camX, camZ, carX, carZ, 1e9, true);
    this.terrain.ensurePhysicsAt(carX, carZ);
    this.stream.update(carX, carZ, true);
  }

  update(dt: number, cam: THREE.Vector3, car: THREE.Vector3) {
    this.terrain.update(cam.x, cam.z, car.x, car.z, 4);
    this.stream.update(car.x, car.z);
    this.waterUpdate(dt);
  }

  heightAt(x: number, z: number) { return worldHeight(x, z); }
  surfaceAt(x: number, z: number): SurfaceId { return worldSurface(x, z); }
  district(x: number, z: number) { return worldDistrict(x, z); }
  street(x: number, z: number) { return worldStreet(x, z); }
  inCity(x: number, z: number) { return inOldMap(x, z); }
  nearestRoad(x: number, z: number) { return nearestRoadPose(x, z); }
}
