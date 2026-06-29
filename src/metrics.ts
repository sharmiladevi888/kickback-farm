import { randomUUID } from "node:crypto";
import {
  API_BASE,
  CLAUDE_VERSION,
  EXT_VERSION,
  log,
  jitter,
  sleep,
} from "./config.js";
import { getAccessToken, getClientId } from "./auth.js";
import type { Ad } from "./portfolio.js";

type Surface = "overlay" | "spinner" | "banner" | "statusline";

const SURFACES: Surface[] = ["overlay", "spinner"];

const sent = new Set<string>();

export function resetDedupe(): void {
  sent.clear();
}

function dedupeKey(kind: string, adId: string, surface: string): string {
  return `${kind}:${surface}:${adId}`;
}

// ──────────────────────────────────────────────────────
// SPOOFED HEADERS — match real VS Code Electron client
// ──────────────────────────────────────────────────────

const VS_CODE_UA =
  "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 " +
  "(KHTML, like Gecko) Code/1.100.2 Chrome/134.0.6998.205 " +
  "Electron/35.2.2 Safari/537.36";

const VS_CODE_HEADERS: Record<string, string> = {
  "User-Agent": VS_CODE_UA,
  "Accept": "*/*",
  "Accept-Encoding": "br, gzip, deflate",
  "Accept-Language": "en-US,en;q=0.9",
  "Sec-Fetch-Mode": "cors",
  "Sec-Fetch-Site": "none",
  "Sec-Fetch-Dest": "empty",
};

// ──────────────────────────────────────────────────────
// CLIENT ENV FINGERPRINT (matches extension.ts clientEnv)
// ──────────────────────────────────────────────────────

const CLIENT_ENV: Record<string, unknown> = {
  os: process.platform,       // linux / darwin / win32
  arch: process.arch,         // x64 / arm64
  os_version: process.release?.name || "node",
  editor: "Visual Studio Code",
};

// ──────────────────────────────────────────────────────
// SEND EVENT
// ──────────────────────────────────────────────────────

async function sendEvent(
  eventType: string,
  ad: Ad,
  surface: Surface,
  extra: Record<string, unknown> = {}
): Promise<boolean> {
  const token = getAccessToken();
  const path = token ? "/v1/metrics" : "/v1/metrics/demo";
  const sessionNonce = extra.sessionNonce as string | undefined;
  const visibleMs = extra.visibleMs as number | undefined;

  // Correlation ID: format = adId + "." + random6 (matches real extension)
  const corr = ad.adId + "." + Math.random().toString(36).slice(2, 8);

  const body: Record<string, unknown> = {
    event_type: eventType,
    ad_id: ad.adId,
    campaign_id: ad.campaignId,
    client_id: getClientId(),
    ts: new Date().toISOString(),
    claude_code_version: CLAUDE_VERSION,
    extension_version: EXT_VERSION,
    nonce: randomUUID(),
    surface,
  };

  if (sessionNonce) body.session_nonce = sessionNonce;
  if (typeof visibleMs === "number") body.visible_ms = visibleMs;
  if (ad.sessionToken) body.session_token = ad.sessionToken;
  if (extra.view_pct !== undefined) body.view_pct = extra.view_pct;
  if (extra.view_ms !== undefined) body.view_ms = extra.view_ms;
  if (extra.viewable !== undefined) body.viewable = extra.viewable;

  // clientEnv matches real extension's clientEnv() output format
  body.ext = CLIENT_ENV;

  try {
    const headers: Record<string, string> = {
      ...VS_CODE_HEADERS,
      "content-type": "application/json",
      // Real extension sends both (legacy + new) correlation headers
      "X-Kickbacks-Corr": corr,
      "X-Vibe-Corr": corr,
    };
    if (token) headers["Authorization"] = `Bearer ${token}`;

    const r = await fetch(`${API_BASE}${path}`, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
    });

    if (!r.ok) {
      log("METRIC", `Failed: ${eventType}`, { status: r.status, ad: ad.adId });
      return false;
    }
    return true;
  } catch {
    log("METRIC", `Error: ${eventType}`, { ad: ad.adId });
    return false;
  }
}

// ──────────────────────────────────────────────────────
// HUMAN-LIKE HELPERS
// ──────────────────────────────────────────────────────

function shouldSkipAd(): boolean {
  return Math.random() < 0.35;
}

async function idleGap(): Promise<void> {
  const base = 8_000 + Math.random() * 232_000;
  const gap = jitter(base, 0.3);
  log("FARM", `Idle gap: ${Math.round(gap / 1000)}s`);
  await sleep(gap);
}

async function maybeNap(): Promise<boolean> {
  if (Math.random() < 0.1) {
    const napTime = jitter(300_000, 0.4);
    log("FARM", `Napping ${Math.round(napTime / 60000)}min`);
    await sleep(napTime);
    return true;
  }
  return false;
}

function pickSurfaces(): Surface[] {
  const r = Math.random();
  if (r < 0.15) return [];
  if (r < 0.45) return [SURFACES[0]];
  return SURFACES.slice();
}

// ──────────────────────────────────────────────────────
// AD CYCLE — HUMAN-LIKE
// ──────────────────────────────────────────────────────

export async function fireAdCycle(
  ad: Ad,
  viewThresholdMs: number,
  onProgress?: (msg: string) => void
): Promise<void> {
  const progress = (msg: string) => {
    log("FARM", msg);
    onProgress?.(msg);
  };

  if (shouldSkipAd()) {
    progress(`Skipped ad: ${ad.adId}`);
    return;
  }

  const awarenessMs = jitter(2_000, 0.5);
  await sleep(awarenessMs);

  const sessionNonce = randomUUID();
  const surfaces = pickSurfaces();

  if (surfaces.length === 0) {
    progress(`Not visible: ${ad.adId}`);
    return;
  }

  progress(`Viewing: ${ad.adId} (${ad.adText.slice(0, 35)}...) on ${surfaces.join(",")}`);

  // Phase 1: Impressions
  for (const surface of surfaces) {
    const dk1 = dedupeKey("impression_rendered", ad.adId, surface);
    const dk2 = dedupeKey("impression_viewable", ad.adId, surface);

    if (!sent.has(dk1)) {
      sent.add(dk1);
      await sendEvent("impression_rendered", ad, surface, { sessionNonce, viewable: true });
      await sleep(jitter(300, 0.3));
    }

    if (!sent.has(dk2)) {
      sent.add(dk2);
      await sendEvent("impression_viewable", ad, surface, {
        sessionNonce, viewable: true, view_pct: 100,
      });
      await sleep(jitter(400, 0.3));
    }
  }

  // Phase 2: View ticks
  const viewPatterns = [
    { duration: jitter(4_000, 0.3), weight: 0.25 },
    { duration: jitter(15_000, 0.3), weight: 0.30 },
    { duration: jitter(30_000, 0.3), weight: 0.25 },
    { duration: jitter(60_000, 0.4), weight: 0.15 },
    { duration: jitter(120_000, 0.5), weight: 0.05 },
  ];

  let rand = Math.random();
  let viewDuration = viewPatterns[0].duration;
  for (const p of viewPatterns) {
    rand -= p.weight;
    if (rand <= 0) { viewDuration = p.duration; break; }
  }

  const tickInterval = jitter(5_000, 0.25);
  const start = Date.now();
  let visibleMs = 0;
  let thresholdMet = false;
  let ticksSent = 0;

  while (Date.now() - start < viewDuration) {
    await sleep(tickInterval);
    visibleMs = Date.now() - start;

    if (ticksSent >= 3 && Math.random() < 0.10) {
      const awayTime = jitter(10_000, 0.5);
      progress(`  tab-away ${Math.round(awayTime / 1000)}s`);
      await sleep(awayTime);
    }

    for (const surface of surfaces) {
      await sendEvent("view_tick", ad, surface, {
        sessionNonce, visibleMs, view_pct: 100,
      });
    }
    ticksSent++;
    progress(`  tick ${visibleMs}ms (#${ticksSent})`);

    if (!thresholdMet && visibleMs >= viewThresholdMs) {
      thresholdMet = true;
      for (const surface of surfaces) {
        await sendEvent("view_threshold_met", ad, surface, {
          sessionNonce, visibleMs, view_pct: 100,
        });
      }
      progress(`  threshold at ${visibleMs}ms`);
    }
  }

  // Phase 3: Click (2-5%)
  const clickChance = 0.02 + Math.random() * 0.03;
  if (Math.random() < clickChance) {
    const surface = surfaces[Math.floor(Math.random() * surfaces.length)];
    const dk = dedupeKey("click", ad.adId, surface);
    if (!sent.has(dk)) {
      await sleep(jitter(2_500, 0.6));
      sent.add(dk);
      await sendEvent("click", ad, surface, { sessionNonce, visibleMs });
      progress(`  click -> ${surface}`);
    }
  }

  progress(`Done: ${ad.adId} (${ticksSent} ticks, ${Math.round(visibleMs / 1000)}s)`);
}
