import { VaultError, WrongPassword, decryptEntries, deriveKey, parseVault, safeLink, sameKey, searchEntries } from "./vault.js";
import * as onedrive from "./onedrive.js";
import * as store from "./store.js";

const LOCK_AFTER = 60_000; // one minute without use, including time spent in other apps
const $ = (id) => document.getElementById(id);

let saved = null;    // {text, when, source}: the encrypted file kept on this phone
let vault = null;    // the parsed (still encrypted) file
let key = null;      // set only while unlocked
let entries = [];    // decrypted; emptied on lock
let kind = "login";
let lastUse = 0;
let toastTimer;

// ---------- screens

function show(id) {
  for (const s of ["start", "lock", "list", "detail"]) $(s).hidden = s !== id;
  scrollTo(0, 0);
}

function toast(text) {
  $("toast").textContent = text;
  $("toast").hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { $("toast").hidden = true; }, 4000);
}

function updatedText() {
  const when = new Date(saved.when).toLocaleString([], { dateStyle: "medium", timeStyle: "short" });
  return (saved.source === "onedrive" ? "From OneDrive, " : "From a file, ") + when;
}

function lock(message = "Enter your master password to unlock.") {
  key = null;
  entries = [];
  $("password").value = "";
  $("search").value = "";
  $("entries").replaceChildren();
  $("fields").replaceChildren();
  $("detail-title").textContent = "";
  $("lock-error").textContent = "";
  if (!saved) return show("start");
  $("lock-message").textContent = message;
  $("lock-updated").textContent = updatedText();
  show("lock");
}

function renderList() {
  for (const k of ["login", "note"]) {
    $("tab-" + k).setAttribute("aria-pressed", String(k === kind));
    const n = entries.filter((e) => e.kind === k).length;
    $("tab-" + k).textContent = `${k === "login" ? "Logins" : "Private notes"} (${n})`;
  }
  const found = searchEntries(entries, $("search").value, kind);
  $("entries").replaceChildren(...found.map((e) => {
    const li = document.createElement("li");
    const b = document.createElement("button");
    b.type = "button";
    const title = document.createElement("span");
    title.textContent = e.title;
    b.append(title);
    if (e.kind === "login" && e.username) {
      const user = document.createElement("span");
      user.className = "muted";
      user.textContent = e.username;
      b.append(user);
    }
    b.addEventListener("click", () => showEntry(e));
    li.append(b);
    return li;
  }));
  $("empty").hidden = found.length > 0;
  $("empty").textContent = $("search").value.trim() ? "Nothing matches on this tab."
    : kind === "login" ? "No logins yet. Add them on your PC." : "No private notes yet. Add them on your PC.";
  $("updated").textContent = updatedText();
}

function showEntry(e) {
  $("detail-title").textContent = e.title;
  $("fields").replaceChildren();
  if (e.kind === "login") {
    addField("Username", e.username);
    addField("Password", e.password, { secret: true });
    addField("Website", e.url, { link: safeLink(e.url) });
    addField("Notes", e.notes);
  } else {
    addField("Note", e.notes);
  }
  show("detail");
}

function addField(label, value, { secret = false, link = null } = {}) {
  if (!value) return;
  const box = document.createElement("section");
  box.className = "field";
  const name = document.createElement("div");
  name.className = "muted";
  name.textContent = label;
  const text = document.createElement("div");
  text.className = secret ? "value secret" : "value";
  if (link) {
    const a = document.createElement("a");
    a.href = link;
    a.target = "_blank";
    a.rel = "noopener noreferrer";
    a.textContent = value;
    text.append(a);
  } else {
    text.textContent = secret ? "••••••••••••" : value;
  }
  const actions = document.createElement("div");
  actions.className = "actions";
  actions.append(button("Copy", () => copy(value, label)));
  if (secret) {
    const toggle = button("Show", () => {
      const showing = toggle.textContent === "Hide";
      text.textContent = showing ? "••••••••••••" : value;
      toggle.textContent = showing ? "Show" : "Hide";
    });
    actions.append(toggle);
  }
  box.append(name, text, actions);
  $("fields").append(box);
}

function button(text, onClick) {
  const b = document.createElement("button");
  b.type = "button";
  b.textContent = text;
  b.addEventListener("click", onClick);
  return b;
}

async function copy(value, label) {
  try {
    await navigator.clipboard.writeText(value);
    toast(`${label} copied. It stays on the clipboard until you copy something else.`);
  } catch {
    toast("Your phone didn't allow copying.");
  }
}

// ---------- unlocking

async function unlock(event) {
  event.preventDefault();
  const password = $("password").value;
  if (!password || $("unlock").disabled) return;
  $("lock-error").textContent = "";
  $("unlock").disabled = true;
  $("unlock").textContent = "Unlocking…";
  await new Promise((r) => setTimeout(r, 50)); // let the button redraw before the slow part
  const target = vault;
  try {
    const k = await deriveKey(target, password);
    const found = await decryptEntries(target, k);
    if (vault !== target) throw new VaultError("The vault was just updated. Please unlock again.");
    key = k;
    entries = found;
    $("password").value = "";
    lastUse = Date.now();
    renderList();
    show("list");
    refresh({ quiet: true });
  } catch (e) {
    $("password").value = "";
    $("lock-error").textContent = e instanceof VaultError ? e.message : "This phone couldn't unlock the vault (it may be low on memory).";
    if (e instanceof WrongPassword) $("password").focus();
  } finally {
    $("unlock").disabled = false;
    $("unlock").textContent = "Unlock";
  }
}

// ---------- getting the vault onto the phone

/** Keep a newly fetched file, and show its contents if we're unlocked. */
async function accept(text, source) {
  const next = parseVault(text); // refuses anything that isn't a vault, before replacing ours
  const wasKey = key;
  const old = vault;
  const changed = !saved || saved.text !== text;
  const fresh = wasKey && changed && sameKey(old, next) ? await decryptEntries(next, wasKey) : null;
  const record = { text, when: Date.now(), source };
  await store.save(record);
  saved = record;
  vault = next;
  if (!key) return lock();
  if (!changed) {
    if (!$("list").hidden) renderList();
  } else if (fresh) {
    entries = fresh;
    if (!$("list").hidden) renderList();
    else if (!$("detail").hidden) toast("The vault was updated. Go back to see the latest.");
  } else {
    lock(source === "onedrive" ? "The master password was changed on another device. Unlock with the new one."
      : "Enter this vault's master password.");
  }
}

let refreshing = false;
async function refresh({ quiet = false } = {}) {
  if (!onedrive.configured || refreshing) return;
  refreshing = true;
  try {
    await accept(await onedrive.download(), "onedrive");
    if (!quiet) toast("Up to date.");
  } catch (e) {
    if (quiet) return; // the copy on the phone still works
    if (e instanceof onedrive.SignInNeeded) {
      lock();
      await onedrive.signIn();
    } else {
      toast(e instanceof TypeError ? "Couldn't reach OneDrive. Check your connection." : e.message);
    }
  } finally {
    refreshing = false;
  }
}

async function fileChosen() {
  const file = $("file").files[0];
  $("file").value = "";
  if (!file) return;
  try {
    if (file.size > 20_000_000) throw new VaultError("That file is too big to be a vault.");
    await accept(await file.text(), "file");
  } catch (e) {
    toast(e.message);
  }
}

async function forget() {
  if (!confirm("Remove the vault from this phone?\n\nYour vault in OneDrive and on your PC isn't affected.")) return;
  await store.clear();
  await onedrive.forget();
  saved = vault = null;
  lock();
}

// ---------- locking by itself

const used = () => { lastUse = Date.now(); };
for (const type of ["pointerdown", "keydown", "scroll"]) addEventListener(type, used, { passive: true, capture: true });

const lockIfIdle = () => {
  if (key && Date.now() - lastUse > LOCK_AFTER) lock("Locked after a minute without use.");
};
setInterval(lockIfIdle, 5000);

document.addEventListener("visibilitychange", () => {
  if (document.hidden) {
    $("cover").hidden = !key;
  } else {
    lockIfIdle(); // timers pause in the background, so check before uncovering
    $("cover").hidden = true;
    if (key) refresh({ quiet: true });
  }
});
addEventListener("pagehide", () => lock());

// ---------- start

async function main() {
  if (self !== top) return; // never run inside another site's page
  $("unlock-form").addEventListener("submit", unlock);
  $("search").addEventListener("input", renderList);
  $("lock-now").addEventListener("click", () => lock("Vault locked."));
  $("back").addEventListener("click", () => { $("fields").replaceChildren(); renderList(); show("list"); });
  for (const k of ["login", "note"]) $("tab-" + k).addEventListener("click", () => { kind = k; renderList(); });
  for (const id of ["choose", "lock-choose"]) $(id).addEventListener("click", () => $("file").click());
  for (const id of ["signin", "refresh", "lock-refresh"]) {
    $(id).hidden = !onedrive.configured;
    $(id).addEventListener("click", () => refresh());
  }
  $("file").addEventListener("change", fileChosen);
  $("forget").addEventListener("click", forget);

  saved = (await store.load()) ?? null;
  if (saved) vault = parseVault(saved.text);
  lock();

  if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js").catch(() => {});
  navigator.storage?.persist?.();

  try {
    const justSignedIn = await onedrive.init();
    await refresh({ quiet: !justSignedIn });
  } catch {
    toast("Microsoft sign-in didn't finish. Please try again.");
  }
}

main();
