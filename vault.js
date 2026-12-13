// Opens vault files written by the desktop app (see vault.py for the format).
// Read-only for now: nothing here can change or write a vault.
// Argon2id comes from hash-wasm (global `hashwasm`); AES-256-GCM from the browser itself.

export class VaultError extends Error {}
export class WrongPassword extends VaultError {}

const b64d = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

// Must match Python's json.dumps(header, sort_keys=True, separators=(",", ":")).
function canonical(v) {
  if (v && typeof v === "object" && !Array.isArray(v)) {
    return "{" + Object.keys(v).sort().map((k) => JSON.stringify(k) + ":" + canonical(v[k])).join(",") + "}";
  }
  return JSON.stringify(v);
}

export function parseVault(text) {
  let d;
  try {
    d = JSON.parse(text);
  } catch {
    throw new VaultError("This isn't a Password Vault file.");
  }
  if (!d || d.format !== "pwvault") throw new VaultError("This isn't a Password Vault file.");
  if (d.version !== 1) throw new VaultError("This vault was made by a newer version of Password Vault.");
  const k = d.kdf;
  const whole = (n, min, max) => Number.isInteger(n) && n >= min && n <= max;
  // Limits stop a damaged or hostile file from freezing the phone.
  if (!k || k.name !== "argon2id" || !whole(k.lanes, 1, 16) || !whole(k.iterations, 1, 64) ||
      !whole(k.memory_cost, 8 * k.lanes, 1024 * 1024)) {
    throw new VaultError("The vault file's settings are damaged.");
  }
  try {
    return { kdf: k, salt: b64d(k.salt), nonce: b64d(d.nonce), ciphertext: b64d(d.ciphertext) };
  } catch {
    throw new VaultError("The vault file is damaged.");
  }
}

export const sameKey = (a, b) => canonical(a.kdf) === canonical(b.kdf);

export async function deriveKey(vault, password) {
  const raw = await globalThis.hashwasm.argon2id({
    password: new TextEncoder().encode(password),
    salt: vault.salt,
    parallelism: vault.kdf.lanes,
    iterations: vault.kdf.iterations,
    memorySize: vault.kdf.memory_cost,
    hashLength: 32,
    outputType: "binary",
  });
  try {
    // Not extractable: page code can use the key but never read it back.
    return await crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["decrypt"]);
  } finally {
    raw.fill(0);
  }
}

export async function decryptEntries(vault, key) {
  const aad = new TextEncoder().encode(canonical({ format: "pwvault", version: 1, kdf: vault.kdf }));
  let plain;
  try {
    plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: vault.nonce, additionalData: aad }, key, vault.ciphertext);
  } catch {
    throw new WrongPassword("That password isn't right.");
  }
  try {
    const { entries } = JSON.parse(new TextDecoder().decode(plain));
    return entries.map((e) => ({
      title: "", username: "", password: "", url: "", notes: "", kind: "login", ...e,
    }));
  } catch {
    throw new VaultError("The vault's contents are damaged.");
  }
}

export function searchEntries(entries, query, kind) {
  const q = query.trim().toLowerCase();
  return entries
    .filter((e) => e.kind === kind && (!q || [e.title, e.username, e.url, e.notes].some((s) => s.toLowerCase().includes(q))))
    .sort((a, b) => a.title.localeCompare(b.title, undefined, { sensitivity: "base" }));
}

// Only ever link to real web addresses (never javascript: and the like).
export function safeLink(url) {
  if (!url) return null;
  try {
    const u = new URL(/^[a-z][a-z0-9+.-]*:/i.test(url) && !/^[^/:]+:\d+/.test(url) ? url : "https://" + url);
    return u.protocol === "https:" || u.protocol === "http:" ? u.href : null;
  } catch {
    return null;
  }
}
