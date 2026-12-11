import { RAPIER, GROUP_STATIC, type Physics, type SurfaceSource } from '../../physics/physics';

/**
 * Colisores estáticos "sob demanda": troncos, rochas, guardrails, defensas e pilares só existem
 * no Rapier perto do carro (milhares no mundo, ~centenas ativos). Mantém o passo de física barato.
 */
interface Item { x: number; z: number; make: () => RAPIER.ColliderDesc; surface: SurfaceSource; col: RAPIER.Collider | null; owner: number }

const CELL = 64;
const key = (i: number, j: number) => (i + 1000) * 4096 + (j + 1000);

export class ColliderStreamer {
  private items: Item[] = [];
  private free: number[] = [];
  private grid = new Map<number, number[]>();
  private active = new Set<number>();
  private lastX = 1e9; private lastZ = 1e9;
  constructor(private physics: Physics, private rin = 110, private rout = 170) {}

  get total() { return this.items.length - this.free.length; }
  get activeCount() { return this.active.size; }

  add(x: number, z: number, make: () => RAPIER.ColliderDesc, surface: SurfaceSource = 'concrete', owner = 0) {
    const it: Item = { x, z, make, surface, col: null, owner };
    const id = this.free.length ? this.free.pop()! : this.items.length;
    this.items[id] = it;
    const k = key(Math.floor(x / CELL), Math.floor(z / CELL));
    let l = this.grid.get(k);
    if (!l) { l = []; this.grid.set(k, l); }
    l.push(id);
    this.lastX = 1e9; // força reavaliação
    return id;
  }

  /** Remove todos os itens de um dono (ex.: setor de terreno descarregado). */
  dropOwner(owner: number) {
    for (const [k, l] of this.grid) {
      const keep: number[] = [];
      for (const id of l) {
        const it = this.items[id];
        if (it && it.owner === owner) {
          if (it.col) { this.physics.surfaceOf.delete(it.col.handle); this.physics.world.removeCollider(it.col, false); this.active.delete(id); }
          (this.items as (Item | undefined)[])[id] = undefined;
          this.free.push(id);
        } else keep.push(id);
      }
      if (keep.length) this.grid.set(k, keep); else this.grid.delete(k);
    }
  }

  update(x: number, z: number, force = false) {
    if (!force && Math.hypot(x - this.lastX, z - this.lastZ) < 20) return;
    this.lastX = x; this.lastZ = z;
    // desativa os que ficaram longe
    for (const id of this.active) {
      const it = this.items[id];
      if (!it || Math.hypot(it.x - x, it.z - z) > this.rout) {
        if (it?.col) { this.physics.surfaceOf.delete(it.col.handle); this.physics.world.removeCollider(it.col, false); it.col = null; }
        this.active.delete(id);
      }
    }
    // ativa os próximos
    const r = Math.ceil(this.rin / CELL);
    const ci = Math.floor(x / CELL), cj = Math.floor(z / CELL);
    for (let j = cj - r; j <= cj + r; j++) for (let i = ci - r; i <= ci + r; i++) {
      const l = this.grid.get(key(i, j));
      if (!l) continue;
      for (const id of l) {
        const it = this.items[id];
        if (!it || it.col || Math.hypot(it.x - x, it.z - z) > this.rin) continue;
        const c = this.physics.world.createCollider(it.make().setCollisionGroups(GROUP_STATIC)); // sem corpo pai: barato de incluir/remover
        this.physics.surfaceOf.set(c.handle, it.surface);
        it.col = c;
        this.active.add(id);
      }
    }
  }
}
