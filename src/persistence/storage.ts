/**
 * Camada de persistência abstrata. Hoje: IndexedDB local.
 * Futuro: implementar StorageAdapter para um Supabase exclusivo do jogo (Fase 6).
 */
export interface StorageAdapter {
  readonly kind: string;
  get<T>(key: string): Promise<T | undefined>;
  set<T>(key: string, value: T): Promise<void>;
  delete(key: string): Promise<void>;
}

export class IndexedDBAdapter implements StorageAdapter {
  readonly kind = 'indexeddb-local';
  private db: Promise<IDBDatabase>;

  constructor(name = 'pro-drive', store = 'kv') {
    this.db = new Promise((resolve, reject) => {
      const req = indexedDB.open(name, 1);
      req.onupgradeneeded = () => req.result.createObjectStore(store);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    this.store = store;
  }
  private store: string;

  private async tx<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest): Promise<T> {
    const db = await this.db;
    return new Promise((resolve, reject) => {
      const t = db.transaction(this.store, mode);
      const r = fn(t.objectStore(this.store));
      t.oncomplete = () => resolve(r.result as T);
      t.onerror = () => reject(t.error);
    });
  }
  get<T>(key: string) { return this.tx<T | undefined>('readonly', (s) => s.get(key)); }
  async set<T>(key: string, value: T) { await this.tx('readwrite', (s) => s.put(value, key)); }
  async delete(key: string) { await this.tx('readwrite', (s) => s.delete(key)); }
}

/** Fallback em memória (ex.: navegação privada sem IndexedDB). Não persiste. */
export class MemoryAdapter implements StorageAdapter {
  readonly kind = 'memoria-volatil';
  private m = new Map<string, unknown>();
  async get<T>(k: string) { return this.m.get(k) as T | undefined; }
  async set<T>(k: string, v: T) { this.m.set(k, structuredClone(v)); }
  async delete(k: string) { this.m.delete(k); }
}
