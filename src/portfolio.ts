import { API_BASE, CLAUDE_VERSION, log } from "./config.js";

const VS_CODE_HEADERS: Record<string, string> = {
  "User-Agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Code/1.100.2 Chrome/134.0.6998.205 Electron/35.2.2 Safari/537.36",
  "Accept": "*/*",
};
import { getAccessToken, getClientId } from "./auth.js";

export interface Ad {
  adId: string;
  campaignId: string;
  adText: string;
  iconRef: string;
  iconUrl: string;
  clickUrl: string;
  sessionToken: string;
  demo: boolean;
}

export interface Portfolio {
  ads: Ad[];
  ttlMs: number;
  rotationMs: number;
  viewThresholdMs: number;
  queueId: string;
}

export async function fetchPortfolio(): Promise<Portfolio | null> {
  const token = getAccessToken();
  const clientId = getClientId();

  const headers: Record<string, string> = { ...VS_CODE_HEADERS };
  let url: string;

  if (token) {
    url = `${API_BASE}/v1/portfolio?claude_code_version=${encodeURIComponent(CLAUDE_VERSION)}`;
    headers["Authorization"] = `Bearer ${token}`;
  } else {
    url = `${API_BASE}/v1/portfolio/demo?claude_code_version=${encodeURIComponent(CLAUDE_VERSION)}&client_id=${encodeURIComponent(clientId)}`;
  }

  try {
    const r = await fetch(url, { headers });
    if (!r.ok) {
      log("PORTFOLIO", "Fetch failed", { status: r.status });
      return null;
    }

    const body = (await r.json()) as {
      ttl_seconds: number;
      view_threshold_seconds?: number;
      rotation_interval_seconds?: number;
      queue_id?: string;
      ads: {
        ad_id: string;
        campaign_id: string;
        title_text: string;
        icon_ref: string;
        icon_url?: string;
        click_url: string;
        session_token?: string;
      }[];
    };

    const ads: Ad[] = (body.ads || []).map((a) => ({
      adId: a.ad_id,
      campaignId: a.campaign_id,
      adText: a.title_text,
      iconRef: a.icon_ref,
      iconUrl: a.icon_url || "",
      clickUrl: a.click_url,
      sessionToken: a.session_token || "",
      demo: !token,
    }));

    const rotationSec = body.rotation_interval_seconds || 120;
    const rotationMs = Math.max(15_000, rotationSec * 1000);
    const ttlMs = Math.min(3600_000, Math.max(0, (body.ttl_seconds || 300) * 1000));
    const viewThresholdMs = (body.view_threshold_seconds || 3) * 1000;

    log("PORTFOLIO", `Fetched ${ads.length} ads`, {
      demo: !token,
      rotation: rotationMs,
      threshold: viewThresholdMs,
    });

    return { ads, ttlMs, rotationMs, viewThresholdMs, queueId: body.queue_id || "" };
  } catch (e) {
    log("PORTFOLIO", "Fetch error");
    return null;
  }
}
