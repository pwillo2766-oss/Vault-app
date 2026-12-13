// Keeps the last vault file on the phone so it opens offline. Only the encrypted file is
// ever stored: never the master password, the key or any readable entry.

function db() {
  return new Promise((resolve, reject) => {
    const r = indexedDB.open("password-vault", 1);
    r.onupgradeneeded = () => r.result.createObjectStore("files");
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}

async function run(mode, fn) {
  const d = await db();
  try {
    return await new Promise((resolve, reject) => {
      const t = d.transaction("files", mode);
      const req = fn(t.objectStore("files"));
      t.oncomplete = () => resolve(req.result);
      t.onerror = t.onabort = () => reject(t.error);
    });
  } finally {
    d.close();
  }
}

export const load = () => run("readonly", (s) => s.get("vault")); // {text, when, source}
export const save = (record) => run("readwrite", (s) => s.put(record, "vault"));
export const clear = () => run("readwrite", (s) => s.clear());
