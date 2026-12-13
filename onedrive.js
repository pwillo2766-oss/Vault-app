// Signs in with Microsoft's own library and downloads the encrypted vault from OneDrive.
// The permission asked for (Files.ReadWrite.AppFolder) covers this app's folder only.
import { CLIENT_ID } from "./config.js";

const SCOPES = ["Files.ReadWrite.AppFolder"];
const APP_FOLDER = "https://graph.microsoft.com/v1.0/me/drive/special/approot";
const FILE = "vault.pwv";

export class SignInNeeded extends Error {}
export const configured = Boolean(CLIENT_ID);

let client = null;

/** Start the library. Returns true if we've just come back from the sign-in page. */
export async function init() {
  if (!configured) return false;
  client = await globalThis.msal.createStandardPublicClientApplication({
    auth: {
      clientId: CLIENT_ID,
      authority: "https://login.microsoftonline.com/consumers", // personal Microsoft accounts
      redirectUri: new URL("./", location.href).href,
    },
    cache: { cacheLocation: "localStorage" },
  });
  const result = await client.handleRedirectPromise();
  if (result) client.setActiveAccount(result.account);
  return Boolean(result);
}

const account = () => client?.getActiveAccount() ?? client?.getAllAccounts()[0] ?? null;

/** Leaves this page for Microsoft's sign-in page. */
export function signIn() {
  return client.loginRedirect({ scopes: SCOPES, loginHint: account()?.username });
}

async function token() {
  const who = account();
  if (!who) throw new SignInNeeded();
  try {
    const r = await client.acquireTokenSilent({
      scopes: SCOPES,
      account: who,
      cacheLookupPolicy: globalThis.msal.CacheLookupPolicy.AccessTokenAndRefreshToken,
    });
    return r.accessToken;
  } catch (e) {
    if (!navigator.onLine || e?.errorCode === "no_network_connectivity") throw new Error("You're offline.");
    throw new SignInNeeded();
  }
}

async function graph(url, accessToken) {
  const r = await fetch(url, { headers: { Authorization: "Bearer " + accessToken }, cache: "no-store" });
  if (r.status === 401) throw new SignInNeeded();
  return r;
}

/** Returns the encrypted vault file's text. */
export async function download() {
  const accessToken = await token();
  const r = await graph(`${APP_FOLDER}:/${FILE}`, accessToken);
  if (r.status === 404) {
    const folder = await graph(APP_FOLDER, accessToken);
    const name = folder.ok ? (await folder.json()).name : "Password Vault";
    throw new Error(`There's no vault in OneDrive's Apps\\${name} folder yet. On your PC, use Sync… to move it there.`);
  }
  if (!r.ok) throw new Error(`OneDrive couldn't send the vault (error ${r.status}).`);
  // A short-lived direct link; it must be fetched without our sign-in token.
  const link = (await r.json())["@microsoft.graph.downloadUrl"];
  const file = await fetch(link, { cache: "no-store" });
  if (!file.ok) throw new Error(`OneDrive couldn't send the vault (error ${file.status}).`);
  return file.text();
}

/** Forget the sign-in on this phone (doesn't sign you out of Microsoft elsewhere). */
export async function forget() {
  if (client) await client.clearCache();
}
