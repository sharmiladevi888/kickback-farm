import { randomBytes } from "node:crypto";
import open from "open";
import { API_BASE, readAuth, writeAuth, log, sleep, jitter } from "./config.js";

const VS_CODE_HEADERS: Record<string, string> = {
  "User-Agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Code/1.100.2 Chrome/134.0.6998.205 Electron/35.2.2 Safari/537.36",
  "Accept": "*/*",
  "Accept-Encoding": "br, gzip, deflate",
  "Accept-Language": "en-US,en;q=0.9",
};

export async function signIn(): Promise<string> {
  log("AUTH", "Starting OAuth sign-in flow...");

  const startRes = await fetch(`${API_BASE}/v1/auth/extension/start`, {
    redirect: "manual",
    headers: VS_CODE_HEADERS,
  });

  const location = startRes.headers.get("location");
  if (!location) throw new Error("No redirect location from /auth/extension/start");

  const url = new URL(location);
  const state = url.searchParams.get("state");
  if (!state) throw new Error("No state param in redirect URL");

  log("AUTH", "Opening browser for Google OAuth...", { state });
  await open(location);

  // Poll for token
  for (let i = 0; i < 120; i++) {
    await sleep(jitter(1500, 0.1));
    try {
        const r = await fetch(
        `${API_BASE}/v1/auth/extension/poll?state=${encodeURIComponent(state)}`,
        { headers: VS_CODE_HEADERS }
      );
      const j = (await r.json()) as {
        status?: string;
        access_token?: string;
        refresh_token?: string;
      };

      if (j.access_token) {
        const clientId = getOrCreateClientId();
        writeAuth({
          access_token: j.access_token,
          refresh_token: j.refresh_token,
          client_id: clientId,
        });
        log("AUTH", "Sign-in successful!", { gotRefresh: !!j.refresh_token });
        return j.access_token;
      }
    } catch (e) {
      log("AUTH", "Poll error, retrying...");
    }
  }

  throw new Error("Sign-in timed out (3 minutes). Did you complete Google OAuth?");
}

export async function refreshAuth(): Promise<boolean> {
  const auth = readAuth();
  if (!auth.refresh_token) {
    log("AUTH", "No refresh token available");
    return false;
  }

  try {
    const r = await fetch(`${API_BASE}/v1/auth/refresh`, {
      method: "POST",
      headers: { ...VS_CODE_HEADERS, "content-type": "application/json" },
      body: JSON.stringify({ refresh_token: auth.refresh_token }),
    });

    if (!r.ok) {
      if (r.status === 401 || r.status === 403) {
        log("AUTH", "Refresh token rejected", { status: r.status });
        writeAuth({ access_token: undefined });
        return false;
      }
      log("AUTH", "Refresh transient failure", { status: r.status });
      return false;
    }

    const j = (await r.json()) as {
      access_token?: string;
      refresh_token?: string;
    };

    if (!j.access_token) {
      log("AUTH", "Refresh returned no access token");
      return false;
    }

    writeAuth({
      access_token: j.access_token,
      refresh_token: j.refresh_token || auth.refresh_token,
    });
    log("AUTH", "Token refreshed", { rotated: !!j.refresh_token });
    return true;
  } catch (e) {
    log("AUTH", "Refresh network error");
    return false;
  }
}

export async function loadOrSignIn(loginRequired: boolean): Promise<string> {
  const auth = readAuth();

  if (auth.access_token) {
    log("AUTH", "Using saved access token");
    return auth.access_token;
  }

  // Try refresh first
  if (auth.refresh_token) {
    log("AUTH", "Attempting token refresh...");
    const ok = await refreshAuth();
    if (ok) return readAuth().access_token!;
  }

  if (!loginRequired) {
    // Return empty — caller handles demo mode
    return "";
  }

  return signIn();
}

export function getOrCreateClientId(): string {
  const auth = readAuth();
  if (auth.client_id) return auth.client_id;
  const id = randomBytes(12).toString("hex");
  writeAuth({ client_id: id });
  return id;
}

export function getAccessToken(): string | null {
  return readAuth().access_token || null;
}

export function getClientId(): string {
  return readAuth().client_id || getOrCreateClientId();
}

// Auto-refresh timer
let refreshTimer: ReturnType<typeof setInterval> | null = null;

export function startAutoRefresh(intervalMs = 250_000): void {
  if (refreshTimer) clearInterval(refreshTimer);
  refreshTimer = setInterval(async () => {
    const ok = await refreshAuth();
    if (!ok) log("AUTH", "Auto-refresh failed");
  }, jitter(intervalMs));
}

export function stopAutoRefresh(): void {
  if (refreshTimer) {
    clearInterval(refreshTimer);
    refreshTimer = null;
  }
}
