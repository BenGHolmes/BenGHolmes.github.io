// Saves the bike lab's work in the browser's IndexedDB (a database every browser has built in), so a
// refresh doesn't lose it. The photo stays on this machine; nothing is uploaded or committed.

import type { Calibration, LabPoint, Member } from "./project";

export interface SavedProject {
  version: 1;
  photo: Blob;
  photoName: string;
  width: number;
  height: number;
  members: Member[];
  points: LabPoint[];
  /** Run-length encoded masks per member id (see encodeMask in trace.ts). */
  masks: Record<string, Uint32Array>;
  calibration: Calibration;
}

const DB = "bike-lab";
const STORE = "projects";
const KEY = "current";

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function run<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest): Promise<T> {
  const db = await open();
  return new Promise((resolve, reject) => {
    const req = fn(db.transaction(STORE, mode).objectStore(STORE));
    req.onsuccess = () => resolve(req.result as T);
    req.onerror = () => reject(req.error);
  });
}

export const saveProject = (p: SavedProject) => run<void>("readwrite", (s) => s.put(p, KEY));
export const loadProject = () => run<SavedProject | undefined>("readonly", (s) => s.get(KEY));
export const clearProject = () => run<void>("readwrite", (s) => s.delete(KEY));
