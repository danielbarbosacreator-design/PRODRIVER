import { DEFAULT_SETTINGS, DEFAULT_TUNING, type GameSettings } from '../core/config';
import { IndexedDBAdapter, MemoryAdapter, type StorageAdapter } from './storage';

export const SAVE_VERSION = 1;
const KEY = 'save';
const BACKUP_KEY = 'save_backup';

export interface OwnedVehicle { id: string; specId: string; paint: string; plate: string; tuningPreset: string; acquiredAt: string }
export interface SaveData {
  version: number;
  createdAt: string;
  updatedAt: string;
  profile: { name: string };
  money: number; // dinheiro VIRTUAL (R$), sem vínculo com valores reais
  vehicles: OwnedVehicle[];
  activeVehicleId: string;
  garage: { slots: number };
  missionHistory: unknown[];
  progression: { level: number; xp: number; distanceKm: number; driverRating: number; trips: number; earningsTotal: number };
  safePosition: { x: number; y: number; z: number; yaw: number } | null;
  settings: GameSettings;
  /** garagem: veículo ativo e preparações por veículo (opcional — saves antigos não têm) */
  garageData?: import('../garage/store').GarageData;
}

function newPlate() {
  const L = 'ABCDEFGHJKLMNPRSTUVWXYZ';
  const r = (s: string) => s[Math.floor(Math.random() * s.length)];
  const d = () => String(Math.floor(Math.random() * 10));
  return `${r(L)}${r(L)}${r(L)}${d()}${r(L)}${d()}${d()}`;
}

export function freshSave(): SaveData {
  const now = new Date().toISOString();
  return {
    version: SAVE_VERSION,
    createdAt: now,
    updatedAt: now,
    profile: { name: 'Motorista' },
    money: 5000,
    vehicles: [{ id: 'v1', specId: 'popular-hatch', paint: '#c9ced6', plate: newPlate(), tuningPreset: 'original', acquiredAt: now }],
    activeVehicleId: 'v1',
    garage: { slots: 2 },
    missionHistory: [],
    progression: { level: 1, xp: 0, distanceKm: 0, driverRating: 5, trips: 0, earningsTotal: 0 },
    safePosition: null,
    settings: structuredClone(DEFAULT_SETTINGS),
  };
}

/** Migrações de esquema: adicionar aqui quando SAVE_VERSION mudar. */
function migrate(raw: any): SaveData {
  if (!raw || typeof raw !== 'object') throw new Error('Save inválido');
  const base = freshSave();
  if (typeof raw.version !== 'number' || raw.version > SAVE_VERSION) throw new Error(`Versão de save não suportada: ${raw.version}`);
  // v1: completa campos ausentes sem perder dados existentes
  const out: SaveData = { ...base, ...raw, version: SAVE_VERSION };
  out.progression = { ...base.progression, ...(raw.progression ?? {}) };
  out.settings = { ...base.settings, ...(raw.settings ?? {}), tuning: { ...DEFAULT_TUNING, ...(raw.settings?.tuning ?? {}) } };
  // dez/2026: esterço maior — saves com os valores antigos padrão recebem os novos
  if (out.settings.tuning.maxLockDeg === 34) out.settings.tuning.maxLockDeg = DEFAULT_TUNING.maxLockDeg;
  if (out.settings.tuning.highSpeedLockDeg === 5.5) out.settings.tuning.highSpeedLockDeg = DEFAULT_TUNING.highSpeedLockDeg;
  if (out.settings.tuning.esc === 0.5) out.settings.tuning.esc = DEFAULT_TUNING.esc; // controle de estabilidade mais forte
  if (!Array.isArray(out.vehicles) || out.vehicles.length === 0) out.vehicles = base.vehicles;
  if (!out.vehicles.find((v) => v.id === out.activeVehicleId)) out.activeVehicleId = out.vehicles[0].id;
  if (typeof out.money !== 'number' || !isFinite(out.money)) out.money = base.money;
  return out;
}

export class SaveManager {
  data!: SaveData;
  private adapter: StorageAdapter;
  private dirty = false;
  persistent = true;

  constructor(adapter?: StorageAdapter) {
    this.adapter = adapter ?? (typeof indexedDB !== 'undefined' ? new IndexedDBAdapter() : new MemoryAdapter());
  }

  get storageKind() { return this.adapter.kind; }

  async load() {
    try {
      const raw = await this.adapter.get<SaveData>(KEY);
      this.data = raw ? migrate(raw) : freshSave();
      if (!raw) await this.flush(true);
    } catch (e) {
      console.warn('[save] falha ao carregar, tentando backup', e);
      try {
        const b = await this.adapter.get<SaveData>(BACKUP_KEY);
        this.data = b ? migrate(b) : freshSave();
      } catch {
        this.adapter = new MemoryAdapter();
        this.persistent = false;
        this.data = freshSave();
      }
    }
    return this.data;
  }

  markDirty() { this.dirty = true; }

  async flush(force = false) {
    if (!this.dirty && !force) return;
    this.dirty = false;
    this.data.updatedAt = new Date().toISOString();
    const prev = await this.adapter.get<SaveData>(KEY).catch(() => undefined);
    if (prev) await this.adapter.set(BACKUP_KEY, prev); // backup local rotativo
    await this.adapter.set(KEY, this.data);
  }

  exportJson() {
    return JSON.stringify({ app: 'pro-drive', exportedAt: new Date().toISOString(), save: this.data }, null, 2);
  }

  async importJson(text: string) {
    const parsed = JSON.parse(text);
    const data = migrate(parsed?.save ?? parsed);
    this.data = data;
    await this.flush(true);
  }

  /** Reinicia o progresso; mantém configurações gráficas e de controle. */
  async reset() {
    const settings = this.data.settings;
    this.data = freshSave();
    this.data.settings = settings;
    await this.flush(true);
  }
}
