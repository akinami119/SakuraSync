const DB_NAME = "sakurasync-local";
const LEGACY_DB_NAME = "nimbus-local";
const STORE = "projects";
const KEY = "current";

type StoredProject = {
  state: unknown;
  template?: ArrayBuffer;
  templateName?: string;
  updatedAt: number;
};

function openDatabase(name = DB_NAME): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(name, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function read(db: IDBDatabase): Promise<StoredProject | undefined> {
  const value = await new Promise<StoredProject | undefined>((resolve, reject) => {
    const request = db.transaction(STORE).objectStore(STORE).get(KEY);
    request.onsuccess = () => resolve(request.result as StoredProject | undefined);
    request.onerror = () => reject(request.error);
  });
  db.close();
  return value;
}

export async function saveLocalProject(project: StoredProject): Promise<void> {
  const db = await openDatabase();
  await new Promise<void>((resolve, reject) => {
    const transaction = db.transaction(STORE, "readwrite");
    transaction.objectStore(STORE).put(project, KEY);
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error);
  });
  db.close();
}

export async function loadLocalProject(): Promise<StoredProject | undefined> {
  const current = await read(await openDatabase());
  if (current) return current;
  // One-time migration from the Nimbus-era database: older builds stored the
  // autosaved project under the previous brand name.
  try {
    const legacy = await read(await openDatabase(LEGACY_DB_NAME));
    if (legacy) {
      await saveLocalProject(legacy);
      indexedDB.deleteDatabase(LEGACY_DB_NAME);
      return legacy;
    }
  } catch { /* a missing legacy database is fine */ }
  return undefined;
}

export async function clearLocalProject(): Promise<void> {
  const db = await openDatabase();
  await new Promise<void>((resolve, reject) => {
    const transaction = db.transaction(STORE, "readwrite");
    transaction.objectStore(STORE).delete(KEY);
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error);
  });
  db.close();
}
