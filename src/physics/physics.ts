import RAPIER from '@dimforge/rapier3d-compat';
import type { SurfaceId } from './surfaces';

export { RAPIER };

/** Grupos de colisão: estático (cenário) e veículos. */
export const GROUP_STATIC = (0x0001 << 16) | 0xffff;
export const GROUP_VEHICLE = (0x0002 << 16) | 0xffff;
export const QUERY_STATIC_ONLY = (0x0001 << 16) | 0x0001;

export type SurfaceSource = SurfaceId | 'map';

export interface RayHit { distance: number; normal: { x: number; y: number; z: number }; colliderHandle: number }

export class Physics {
  world!: RAPIER.World;
  events!: RAPIER.EventQueue;
  /** superfície por collider; 'map' = consultar o mapa de superfícies por posição */
  surfaceOf = new Map<number, SurfaceSource>();
  ground!: RAPIER.RigidBody;
  impacts: { handle1: number; handle2: number; force: number }[] = [];

  async init() {
    await RAPIER.init();
    this.world = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
    this.events = new RAPIER.EventQueue(true);
    this.ground = this.world.createRigidBody(RAPIER.RigidBodyDesc.fixed());
  }

  set timestep(dt: number) { this.world.timestep = dt; }

  step() {
    this.impacts.length = 0;
    this.world.step(this.events);
    this.events.drainContactForceEvents((e) => {
      this.impacts.push({ handle1: e.collider1(), handle2: e.collider2(), force: e.totalForceMagnitude() });
    });
  }

  private addStatic(desc: RAPIER.ColliderDesc, surface: SurfaceSource = 'map') {
    desc.setCollisionGroups(GROUP_STATIC).setFriction(0.6).setRestitution(0.05);
    const c = this.world.createCollider(desc, this.ground);
    this.surfaceOf.set(c.handle, surface);
    return c;
  }

  box(cx: number, cy: number, cz: number, hx: number, hy: number, hz: number, yaw = 0, surface: SurfaceSource = 'map') {
    const d = RAPIER.ColliderDesc.cuboid(hx, hy, hz).setTranslation(cx, cy, cz);
    if (yaw) d.setRotation({ x: 0, y: Math.sin(yaw / 2), z: 0, w: Math.cos(yaw / 2) });
    return this.addStatic(d, surface);
  }

  cylinder(cx: number, cy: number, cz: number, halfHeight: number, radius: number) {
    return this.addStatic(RAPIER.ColliderDesc.cylinder(halfHeight, radius).setTranslation(cx, cy, cz));
  }

  convex(points: Float32Array, surface: SurfaceSource = 'map') {
    const d = RAPIER.ColliderDesc.convexHull(points);
    return d ? this.addStatic(d, surface) : null;
  }

  trimesh(vertices: Float32Array, indices: Uint32Array, surface: SurfaceSource = 'map') {
    return this.addStatic(RAPIER.ColliderDesc.trimesh(vertices, indices), surface);
  }

  /** Raycast com normal; ignora o corpo informado. */
  ray(ox: number, oy: number, oz: number, dx: number, dy: number, dz: number, maxDist: number, exclude?: RAPIER.RigidBody, groups?: number): RayHit | null {
    const r = new RAPIER.Ray({ x: ox, y: oy, z: oz }, { x: dx, y: dy, z: dz });
    const hit = this.world.castRayAndGetNormal(r, maxDist, true, undefined, groups, undefined, exclude);
    if (!hit) return null;
    const h = hit as unknown as { timeOfImpact?: number; toi?: number; normal: { x: number; y: number; z: number }; collider: RAPIER.Collider };
    return { distance: h.timeOfImpact ?? h.toi ?? 0, normal: h.normal, colliderHandle: h.collider.handle };
  }
}
