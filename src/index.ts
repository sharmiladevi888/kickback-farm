import { API_BASE, log, sleep, jitter, isActiveHour, msUntilNextActiveWindow, AUTH_PROFILE } from "./config.js";

const VS_CODE_HEADERS: Record<string, string> = {
  "User-Agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Code/1.100.2 Chrome/134.0.6998.205 Electron/35.2.2 Safari/537.36",
  "Accept": "*/*",
};
import { getAccessToken } from "./auth.js";
import {
  loadOrSignIn,
  refreshAuth,
  startAutoRefresh,
  stopAutoRefresh,
  getOrCreateClientId,
} from "./auth.js";
import { fetchPortfolio, type Ad } from "./portfolio.js";
import { fireAdCycle, resetDedupe } from "./metrics.js";

const LOGIN_MODE = process.argv.includes("--login");
const STATUS_INTERVAL = 600_000; // 10 min (not too frequent)

async function checkEarnings(): Promise<void> {
  const token = getAccessToken();
  if (!token) {
    log("EARNINGS", "Not signed in, skipping earnings check");
    return;
  }

  try {
    const r = await fetch(`${API_BASE}/v1/earnings`, {
      headers: { ...VS_CODE_HEADERS, Authorization: `Bearer ${token}` },
    });
    if (!r.ok) {
      log("EARNINGS", "Fetch failed", { status: r.status });
      return;
    }
    const j = (await r.json()) as {
      lifetime_usd: string;
      today_usd: string;
      cap?: { scope: string; cap_usd: string; reset_seconds: number };
    };
    log("EARNINGS", `💰 Today: $${j.today_usd} | Lifetime: $${j.lifetime_usd}`, {
      cap: j.cap ? `${j.cap.scope} $${j.cap.cap_usd}` : "none",
    });
  } catch {
    log("EARNINGS", "Network error");
  }
}

async function checkKillswitch(): Promise<boolean> {
  try {
    const r = await fetch(`${API_BASE}/v1/killswitch?version=1.0.34&campaign=all`, { headers: VS_CODE_HEADERS });
    if (!r.ok) return false;
    const j = (await r.json()) as { killed?: boolean; reason?: string };
    if (j.killed) {
      log("KILLSWITCH", `KILLED: ${j.reason || "unknown"}`);
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

async function acceptConsent(): Promise<void> {
  const token = getAccessToken();
  if (!token) return;
  try {
    const r = await fetch(`${API_BASE}/v1/me/consent`, {
      headers: { ...VS_CODE_HEADERS, Authorization: `Bearer ${token}` },
    });
    if (!r.ok) return;
    const j = (await r.json()) as {
      tos_accepted_version?: string | null;
      current_tos_version?: string;
    };
    if (j.tos_accepted_version) {
      log("CONSENT", `ToS accepted (v${j.tos_accepted_version})`);
      return;
    }
    const r2 = await fetch(`${API_BASE}/v1/me/consent`, {
      method: "POST",
      headers: { ...VS_CODE_HEADERS, Authorization: `Bearer ${token}` },
    });
    if (r2.ok) log("CONSENT", "ToS accepted");
  } catch {
    log("CONSENT", "Consent check failed");
  }
}

async function farmLoop(): Promise<void> {
  log("FARM", "━━━━━━━━━━━━━━━━━━━━━━━━━━");
  log("FARM", "  KICKBACK FARM STARTED");
  log("FARM", "  (human-like mode)");
  log("FARM", "━━━━━━━━━━━━━━━━━━━━━━━━━━");

  const clientId = getOrCreateClientId();
  log("FARM", `Client ID: ${clientId}`);
  log("FARM", `Mode: ${getAccessToken() ? "SIGNED IN" : "DEMO"}`);
  log("FARM", "");

  // Initial portfolio fetch
  let portfolio = await fetchPortfolio();
  if (!portfolio || portfolio.ads.length === 0) {
    log("FARM", "No ads available. Retrying in 60s...");
    await sleep(jitter(60_000));
    portfolio = await fetchPortfolio();
    if (!portfolio || portfolio.ads.length === 0) {
      log("FARM", "Still no ads. Will retry periodically.");
    }
  }

  let adQueue: Ad[] = portfolio?.ads || [];
  let rotationIdx = 0;
  let lastPortfolioFetch = Date.now();
  let lastEarningsCheck = 0;
  const rotationMs = portfolio?.rotationMs || 120_000;
  const viewThresholdMs = portfolio?.viewThresholdMs || 3000;

  log("FARM", `Rotation interval: ${rotationMs}ms`);
  log("FARM", `View threshold: ${viewThresholdMs}ms`);
  log("FARM", "");

  // ─── Main loop: simulated "work sessions" ───
  while (true) {
    // ─── Active hours gate (Jakarta time) ───
    if (!isActiveHour()) {
      const waitMs = msUntilNextActiveWindow();
      const waitMin = Math.round(waitMs / 60_000);
      log("FARM", `🌙 Off-hours. Sleeping until next active window (~${waitMin}min)`);
      await sleep(waitMs);
      log("FARM", "☀️ Active window reached. Resuming...");
      resetDedupe();
    }

    // Simulate one "work session" (1-4h of activity with naps/gaps)
    const sessionDuration = jitter(7_200_000, 0.3); // ~2h ± 30%
    const sessionEnd = Date.now() + sessionDuration;
    log("FARM", `=== New work session (${Math.round(sessionDuration / 60000)}min) ===`);

    while (Date.now() < sessionEnd) {
      // Killswitch check
      const killed = await checkKillswitch();
      if (killed) {
        log("FARM", "Killed. Sleeping 10 min...");
        await sleep(jitter(600_000, 0.3));
        continue;
      }

      // Earnings check (infrequent)
      if (Date.now() - lastEarningsCheck > STATUS_INTERVAL) {
        await checkEarnings();
        lastEarningsCheck = Date.now();
      }

      // Portfolio refresh (every ~60s with jitter)
      if (Date.now() - lastPortfolioFetch > jitter(60_000, 0.3)) {
        const fresh = await fetchPortfolio();
        if (fresh && fresh.ads.length > 0) {
          adQueue = fresh.ads;
          // Don't reset rotation index immediately (looks natural)
        }
        lastPortfolioFetch = Date.now();
      }

      // Fire ad cycle
      if (adQueue.length > 0) {
        const ad = adQueue[rotationIdx % adQueue.length];
        rotationIdx++;
        await fireAdCycle(ad, viewThresholdMs);
      }

      // ─── Idle gap: simulates user typing/reading code ───
      // This is the KEY anti-detection: real users spend most time
      // NOT looking at ads. They're writing code, reading docs, etc.
      const idleTime = jitter(45_000, 0.5); // 22-68s, centered on 45s
      log("FARM", `Working... (${Math.round(idleTime / 1000)}s)`);
      await sleep(idleTime);

      // ─── Occasional long break (coffee, bathroom, meeting) ───
      if (Math.random() < 0.06) {
        const breakTime = jitter(600_000, 0.4); // ~10min ± 40%
        log("FARM", `Taking a break... ${Math.round(breakTime / 60000)}min`);
        await sleep(breakTime);
      }

      // ─── Occasional "VS Code was in background" (2% per cycle) ───
      if (Math.random() < 0.02) {
        const bgTime = jitter(1_800_000, 0.5); // ~30min ± 50%
        log("FARM", `VS Code in background for ${Math.round(bgTime / 60000)}min`);
        await sleep(bgTime);
      }
    }

    // ─── End of work session: "user closes VS Code" ───
    const breakBetweenSessions = jitter(3_600_000, 0.4); // ~1h between sessions
    log("FARM", `Session ended. Next session in ~${Math.round(breakBetweenSessions / 60000)}min`);
    resetDedupe(); // Fresh dedupe for new session
    await sleep(breakBetweenSessions);

    // Refresh portfolio for new session
    const freshPortfolio = await fetchPortfolio();
    if (freshPortfolio && freshPortfolio.ads.length > 0) {
      adQueue = freshPortfolio.ads;
      rotationIdx = 0;
    }
  }
}

async function main(): Promise<void> {
  log("FARM", "Kickback Farm v1.1.0 (human-like)");
  log("FARM", `Profile: ${AUTH_PROFILE}`);
  log("FARM", `API: ${API_BASE}`);
  log("FARM", "");

  try {
    try {
      await loadOrSignIn(LOGIN_MODE);
    } catch (e) {
      if (!LOGIN_MODE) {
        log("FARM", "No session. Running in DEMO mode (no earnings).");
        log("FARM", "Use --login to sign in.");
      } else {
        throw e;
      }
    }

    if (getAccessToken()) await acceptConsent();
    if (getAccessToken()) startAutoRefresh();

    const shutdown = () => {
      log("FARM", "Shutting down...");
      stopAutoRefresh();
      process.exit(0);
    };
    process.on("SIGINT", shutdown);
    process.on("SIGTERM", shutdown);

    await farmLoop();
  } catch (e) {
    log("FARM", `Fatal: ${e instanceof Error ? e.message : String(e)}`);
    stopAutoRefresh();
    process.exit(1);
  }
}

main();
