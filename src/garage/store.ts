import type { SaveData } from '../persistence/save';
import type { VehicleSetup } from './setup';

export interface SavedSetup { name: string; at: string; setup: VehicleSetup }
export interface GarageData { activeSpec: string; setups: Record<string, VehicleSetup>; saved: Record<string, SavedSetup[]> }

/**
 * Persistência das preparações por veículo. Hoje grava dentro do save local (IndexedDB/localStorage via
 * SaveManager). Interface isolada para trocar por um backend no futuro sem mexer na garagem.
 */
export interface SetupBackend {
  data(): GarageData;
  commit(): void;
}

export class SetupStore {
  constructor(private backend: SetupBackend) {}

  static local(save: { data: SaveData; markDirty(): void; flush(force?: boolean): Promise<unknown> }, fallbackSpec: string): SetupStore {
    return new SetupStore({
      data: () => (save.data.garageData ??= { activeSpec: fallbackSpec, setups: {}, saved: {} }),
      commit: () => { save.markDirty(); void save.flush(true); },
    });
  }

  get activeSpec() { return this.backend.data().activeSpec; }
  set activeSpec(id: string) { this.backend.data().activeSpec = id; this.backend.commit(); }

  current(specId: string): VehicleSetup | null {
    const s = this.backend.data().setups[specId];
    return s ? structuredClone(s) : null;
  }

  setCurrent(specId: string, setup: VehicleSetup) {
    this.backend.data().setups[specId] = structuredClone(setup);
    this.backend.commit();
  }

  list(specId: string): SavedSetup[] {
    return (this.backend.data().saved[specId] ?? []).map((x) => structuredClone(x));
  }

  saveAs(specId: string, name: string, setup: VehicleSetup) {
    const d = this.backend.data();
    const arr = (d.saved[specId] ??= []);
    const clean = name.trim().slice(0, 32) || `Setup ${arr.length + 1}`;
    const i = arr.findIndex((x) => x.name === clean);
    const entry = { name: clean, at: new Date().toISOString(), setup: structuredClone(setup) };
    if (i >= 0) arr[i] = entry; else arr.push(entry);
    if (arr.length > 12) arr.shift();
    this.backend.commit();
    return clean;
  }

  remove(specId: string, name: string) {
    const d = this.backend.data();
    d.saved[specId] = (d.saved[specId] ?? []).filter((x) => x.name !== name);
    this.backend.commit();
  }
}
