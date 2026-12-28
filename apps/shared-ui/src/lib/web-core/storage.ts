// These records belong to the browser host. The real note database and its
// files are owned by the core in OPFS.
export function openStore(name: string) {
  return new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(name, 1);
    request.onupgradeneeded = () => request.result.createObjectStore("records");
    request.onerror = () => reject(request.error);
    request.onsuccess = () => resolve(request.result);
  });
}

export function readRecord<T>(database: IDBDatabase, key: string) {
  return new Promise<T | undefined>((resolve, reject) => {
    const request = database.transaction("records").objectStore("records").get(key);
    request.onerror = () => reject(request.error);
    request.onsuccess = () => resolve(request.result as T | undefined);
  });
}

export function writeRecord(database: IDBDatabase, key: string, value?: unknown) {
  return new Promise<void>((resolve, reject) => {
    const transaction = database.transaction("records", "readwrite");
    transaction.onabort = () => reject(transaction.error);
    transaction.oncomplete = () => resolve();
    const store = transaction.objectStore("records");
    if (value === undefined) store.delete(key);
    else store.put(value, key);
  });
}
