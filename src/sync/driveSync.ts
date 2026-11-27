// Cloud sync via Google Drive (drive.file scope).
//
// Architecture:
//   - Auth: Google Identity Services token-client flow. The GIS script is
//     lazy-loaded on first sign-in attempt so the homepage stays light.
//   - Storage: a single JSON file at the user's Drive root, named
//     finance-app-data.json. The Drive file ID is cached in localStorage per
//     user email so subsequent loads skip the lookup query.
//   - Token lifetime: GIS access tokens expire after ~1 hour. On a 401 from
//     Drive, we silently re-acquire a token for the SAME account (login_hint)
//     and verify its identity before using it — a refresh never switches accounts.
//     If the user's GIS session has also expired, status flips to token_expired
//     and the sidebar surfaces a "Sign in" button.

import { exportAllData, importAllData, claimLocalDataFor, clearLocalData } from '../db';

declare global {
  interface Window {
    google?: {
      accounts: {
        oauth2: {
          initTokenClient: (config: {
            client_id: string;
            scope: string;
            login_hint?: string;
            callback: (resp: { access_token?: string; error?: string; error_description?: string }) => void;
            error_callback?: (err: { type: string; message?: string }) => void;
          }) => { requestAccessToken: (overrideConfig?: { prompt?: '' | 'none' | 'consent' | 'select_account' }) => void };
          revoke: (accessToken: string, done: () => void) => void;
        };
      };
    };
  }
}

const CLIENT_ID = import.meta.env.VITE_GOOGLE_OAUTH_CLIENT_ID as string | undefined;
const SCOPES = 'https://www.googleapis.com/auth/drive.file https://www.googleapis.com/auth/userinfo.email https://www.googleapis.com/auth/userinfo.profile openid';
const FILE_NAME = 'finance-app-data.json';
const FILE_ID_LS_KEY = (email: string) => `driveFileId:${email}`;

export interface DriveUser {
  email: string;
  name: string;
  pictureUrl: string | null;
}

let accessToken: string | null = null;
let currentUser: DriveUser | null = null;
let cachedFileId: string | null = null;

export function isConfigured(): boolean {
  return typeof CLIENT_ID === 'string' && CLIENT_ID.length > 0;
}

export function getCurrentUser(): DriveUser | null {
  return currentUser;
}

// ─── GIS lifecycle ─────────────────────────────────────────────

let gsiPromise: Promise<void> | null = null;

export function initGsi(): Promise<void> {
  if (gsiPromise) return gsiPromise;
  gsiPromise = new Promise<void>((resolve, reject) => {
    if (window.google?.accounts?.oauth2) { resolve(); return; }
    const script = document.createElement('script');
    script.src = 'https://accounts.google.com/gsi/client';
    script.async = true;
    script.defer = true;
    script.onload = () => resolve();
    script.onerror = () => reject(new Error('Failed to load Google Identity Services'));
    document.head.appendChild(script);
  });
  return gsiPromise;
}

// One token client per request, so each response can only resolve the request
// that asked for it. (A single shared client with a swapped callback let a
// slow, abandoned request — e.g. the bootstrap silent sign-in after its
// timeout — resolve a *later* request with a different account's token.)
//
// This never touches the module-level accessToken; callers adopt the token
// only after verifying whose it is.
async function requestToken(
  prompt: '' | 'none' | 'consent' | 'select_account',
  loginHint?: string | null,
): Promise<string | null> {
  if (!isConfigured()) throw new Error('Google OAuth client ID not configured (set VITE_GOOGLE_OAUTH_CLIENT_ID)');
  await initGsi();
  if (!window.google?.accounts?.oauth2) throw new Error('GIS script not loaded');
  return new Promise<string | null>((resolve) => {
    const client = window.google!.accounts.oauth2.initTokenClient({
      client_id: CLIENT_ID!,
      scope: SCOPES,
      // Pin silent/refresh requests to the expected account so Google doesn't
      // hand back whichever account is the browser's default.
      ...(loginHint ? { login_hint: loginHint } : {}),
      callback: (resp) => resolve(resp.access_token ?? null),
      // Popup closed / blocked — resolve instead of hanging forever.
      error_callback: () => resolve(null),
    });
    client.requestAccessToken({ prompt });
  });
}

// Monotonic sign-in generation. Any sign-in that finishes after a newer one
// started (or after signOut / abandonPendingSignIn) is discarded, so a stale
// response can never swap the session to a different account.
let authGeneration = 0;

/** Discard any in-flight sign-in (e.g. a silent attempt that timed out). */
export function abandonPendingSignIn(): void {
  authGeneration++;
}

function adoptSession(token: string, user: DriveUser): void {
  if (currentUser && currentUser.email !== user.email) cancelAutoSave();
  accessToken = token;
  currentUser = user;
  cachedFileId = localStorage.getItem(FILE_ID_LS_KEY(user.email));
}

async function fetchUserProfile(token: string): Promise<DriveUser> {
  const r = await fetch('https://www.googleapis.com/oauth2/v3/userinfo', {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!r.ok) throw new Error(`userinfo fetch failed: ${r.status}`);
  const j = await r.json();
  return { email: j.email, name: j.name ?? j.email, pictureUrl: j.picture ?? null };
}

export async function signIn(): Promise<DriveUser> {
  const gen = ++authGeneration;
  const token = await requestToken('select_account');
  if (!token) throw new Error('Sign-in cancelled or failed');
  const user = await fetchUserProfile(token);
  if (gen !== authGeneration) throw new Error('Sign-in cancelled (superseded)');
  adoptSession(token, user);
  return user;
}

/**
 * Silent sign-in, pinned to `expectedEmail` (the local cache's owner) when
 * known. Returns null if Google has no session for that account.
 */
export async function signInSilent(expectedEmail?: string | null): Promise<DriveUser | null> {
  if (!isConfigured()) return null;
  const gen = ++authGeneration;
  try {
    const token = await requestToken('none', expectedEmail);
    if (!token) return null;
    const user = await fetchUserProfile(token);
    if (gen !== authGeneration) return null;
    adoptSession(token, user);
    return user;
  } catch {
    return null;
  }
}

/**
 * Ends the session AND wipes this browser's copy of the data, so the next
 * person to sign in here can't see it. Callers should flush with
 * saveToDrive() first if they want unsynced edits kept.
 */
export async function signOut(): Promise<void> {
  authGeneration++;
  cancelAutoSave();
  const token = accessToken;
  // Drop the session before wiping so the wipe's DB hooks can't schedule a save.
  accessToken = null;
  currentUser = null;
  cachedFileId = null;
  await clearLocalData();
  if (token && window.google?.accounts?.oauth2?.revoke) {
    await new Promise<void>((resolve) => {
      window.google!.accounts.oauth2.revoke(token, () => resolve());
    });
  }
}

// ─── Drive REST helpers ────────────────────────────────────────

async function driveFetch(url: string, init?: RequestInit, attempt = 0): Promise<Response> {
  if (!accessToken) throw new Error('Not signed in');
  const headers = new Headers(init?.headers);
  headers.set('Authorization', `Bearer ${accessToken}`);
  const r = await fetch(url, { ...init, headers });
  if (r.status === 401 && attempt === 0 && currentUser) {
    // Token expired — try a silent refresh for the SAME account and retry once.
    // Verify identity before adopting: never let a refresh switch accounts.
    const expected = currentUser;
    const gen = authGeneration;
    const refreshed = await requestToken('none', expected.email).catch(() => null);
    if (refreshed && gen === authGeneration) {
      const who = await fetchUserProfile(refreshed).catch(() => null);
      if (who?.email === expected.email && gen === authGeneration) {
        accessToken = refreshed;
        return driveFetch(url, init, attempt + 1);
      }
    }
  }
  return r;
}

async function findFileId(): Promise<string | null> {
  if (cachedFileId) return cachedFileId;
  const params = new URLSearchParams({
    q: `name='${FILE_NAME}' and trashed=false`,
    fields: 'files(id,name,modifiedTime)',
    spaces: 'drive',
  });
  const r = await driveFetch(`https://www.googleapis.com/drive/v3/files?${params}`);
  if (!r.ok) throw new Error(`Drive list failed: ${r.status} ${await r.text().catch(() => '')}`);
  const j = await r.json();
  const file = j.files?.[0];
  if (file?.id && currentUser) {
    cachedFileId = file.id;
    localStorage.setItem(FILE_ID_LS_KEY(currentUser.email), file.id);
    return file.id;
  }
  return null;
}

async function createFile(jsonBody: string): Promise<string> {
  // Multipart upload: metadata + media in one request.
  const boundary = '-------ffapp' + Math.random().toString(36).slice(2);
  const delimiter = `\r\n--${boundary}\r\n`;
  const closeDelim = `\r\n--${boundary}--`;
  const metadata = { name: FILE_NAME, mimeType: 'application/json' };
  const body =
    delimiter + 'Content-Type: application/json; charset=UTF-8\r\n\r\n' + JSON.stringify(metadata) +
    delimiter + 'Content-Type: application/json\r\n\r\n' + jsonBody +
    closeDelim;
  const r = await driveFetch('https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id', {
    method: 'POST',
    headers: { 'Content-Type': `multipart/related; boundary=${boundary}` },
    body,
  });
  if (!r.ok) throw new Error(`Drive create failed: ${r.status} ${await r.text().catch(() => '')}`);
  const j = await r.json();
  if (currentUser) localStorage.setItem(FILE_ID_LS_KEY(currentUser.email), j.id);
  cachedFileId = j.id;
  return j.id;
}

async function updateFile(fileId: string, jsonBody: string): Promise<void> {
  const r = await driveFetch(`https://www.googleapis.com/upload/drive/v3/files/${fileId}?uploadType=media`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: jsonBody,
  });
  if (!r.ok) {
    if (r.status === 404) {
      // File was deleted out from under us — clear the cache and re-create.
      cachedFileId = null;
      if (currentUser) localStorage.removeItem(FILE_ID_LS_KEY(currentUser.email));
      throw new Error('Drive file was deleted; re-creating on next save');
    }
    throw new Error(`Drive update failed: ${r.status} ${await r.text().catch(() => '')}`);
  }
}

async function readFile(fileId: string): Promise<string> {
  const r = await driveFetch(`https://www.googleapis.com/drive/v3/files/${fileId}?alt=media`);
  if (!r.ok) throw new Error(`Drive read failed: ${r.status} ${await r.text().catch(() => '')}`);
  return r.text();
}

// ─── Public sync ops ───────────────────────────────────────────

// True while loadFromDrive is replacing local data. Auto-save is suppressed so
// a half-loaded (or just-wiped) DB can never be pushed over the user's file.
let loadInFlight = false;

export async function loadFromDrive(): Promise<{ ok: boolean; reason?: string; emptyRemote?: boolean }> {
  if (!currentUser) return { ok: false, reason: 'not signed in' };
  const user = currentUser;
  loadInFlight = true;
  cancelAutoSave();
  try {
    // Before anything else — including network calls that may fail — make
    // sure the local cache belongs to this account. Otherwise a previous
    // user's numbers would show (and auto-save into this user's Drive)
    // whenever this account has no Drive file yet or the load fails.
    await claimLocalDataFor(user.email);
    const fileId = await findFileId();
    if (!fileId) return { ok: true, emptyRemote: true };
    const text = await readFile(fileId);
    if (!text.trim()) return { ok: true, emptyRemote: true };
    const data = JSON.parse(text);
    if (currentUser !== user) return { ok: false, reason: 'account changed during load' };
    await importAllData(data);
    return { ok: true };
  } catch (err: any) {
    return { ok: false, reason: err?.message ?? String(err) };
  } finally {
    loadInFlight = false;
    // The import's own DB hooks queued a save of data we just read — drop it.
    cancelAutoSave();
  }
}

export async function saveToDrive(): Promise<{ ok: boolean; reason?: string }> {
  if (!currentUser) return { ok: false, reason: 'not signed in' };
  if (loadInFlight) return { ok: false, reason: 'load from Drive in progress' };
  const user = currentUser;
  try {
    const data = await exportAllData();
    if (currentUser !== user) return { ok: false, reason: 'account changed during save' };
    const json = JSON.stringify(data, null, 2);
    let fileId = await findFileId();
    if (!fileId) {
      fileId = await createFile(json);
    } else {
      try {
        await updateFile(fileId, json);
      } catch (e: any) {
        // Recover from a 404 by creating a fresh file.
        if (/deleted/.test(String(e?.message))) await createFile(json);
        else throw e;
      }
    }
    return { ok: true };
  } catch (err: any) {
    return { ok: false, reason: err?.message ?? String(err) };
  }
}

// Debounced auto-save — same name & shape as the old fileSync.scheduleAutoSave
// so we don't have to touch every call site.
let saveTimer: ReturnType<typeof setTimeout> | null = null;
export function scheduleAutoSave(delayMs = 1500): void {
  if (!currentUser || loadInFlight) return;
  if (saveTimer) clearTimeout(saveTimer);
  const user = currentUser;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    // Only save into the Drive of the account that made the edit.
    if (currentUser === user) void saveToDrive();
  }, delayMs);
}

function cancelAutoSave(): void {
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = null;
}

// ─── Manual backup / restore (kept independent of cloud sync) ──

export async function downloadBackup(): Promise<void> {
  const data = await exportAllData();
  const json = JSON.stringify(data, null, 2);
  const blob = new Blob([json], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `finance-${new Date().toISOString().slice(0, 10)}.json`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

export async function uploadBackup(file: File): Promise<{ ok: boolean; reason?: string }> {
  try {
    const text = await file.text();
    const data = JSON.parse(text);
    await importAllData(data);
    // If we're signed in, push the freshly-imported state up so Drive matches.
    if (currentUser) await saveToDrive();
    return { ok: true };
  } catch (err: any) {
    return { ok: false, reason: err?.message ?? String(err) };
  }
}
