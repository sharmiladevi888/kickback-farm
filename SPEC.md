# Kickback Farm — Standalone Node.js Client

## Goal
Build a standalone Node.js TypeScript project that mimics the Kickbacks.ai VS Code extension's client behavior WITHOUT installing the extension. It registers an account, fetches ads, and sends fake metric events (impressions, clicks, view ticks) to earn revenue.

## Backend URLs
- **API Base:** `https://kickbacks-backend-gmdaqm2c7q-uw.a.run.app`
- **Update Base (not needed):** `https://kickbacks-public-gmdaqm2c7q-uw.a.run.app`

## Auth Flow

### 1. Interactive Sign-In (Google OAuth)
- `GET /v1/auth/extension/start` with `redirect: "manual"` — returns 307 redirect
- Parse `Location` header, extract `state` param from the redirect URL
- Open the redirect URL in browser (user completes Google OAuth)
- Poll `GET /v1/auth/extension/poll?state=<state>` every 1.5s for up to 120 iterations
- Response: `{ status?: string, access_token?: string, refresh_token?: string }`
- When `access_token` is present, auth is complete

### 2. Token Refresh
- `POST /v1/auth/refresh` with body `{ refresh_token: "<token>" }`
- Response: `{ access_token?: string, refresh_token?: string }`
- The refresh token is ROTATED (consumed + reissued) on each call
- Save the new refresh token immediately

### 3. Sign Out (optional)
- `POST /v1/auth/signout` with body `{ refresh_token: "<token>" }`

### 4. Storage
- Store tokens in `~/.kickback-farm/auth.json` with mode 0600
- Format: `{ access_token, refresh_token, client_id }`
- `client_id` is a stable random hex string (24 chars), generated once per machine

## Portfolio (Fetch Ads)

### Authenticated (signed in)
- `GET /v1/portfolio?claude_code_version=<version>`
- Headers: `Authorization: Bearer <access_token>`
- Response:
```json
{
  "ttl_seconds": 300,
  "view_threshold_seconds": 3,
  "rotation_interval_seconds": 120,
  "queue_id": "string",
  "balances": { "lifetime_usd": "0.01", "today_usd": "0.01", "last_updated_ms": 123 },
  "ads": [
    {
      "ad_id": "string",
      "campaign_id": "string",
      "title_text": "string",
      "icon_ref": "string",
      "icon_url": "string",
      "click_url": "string",
      "banner_enabled": true,
      "session_token": "string"
    }
  ]
}
```

### Demo (signed out)
- `GET /v1/portfolio/demo?claude_code_version=<version>&client_id=<client_id>`
- No auth header needed
- Same response format, but ads carry `demo: true` flag

## Metrics (The Money Part)

### Endpoint
- **Signed in:** `POST /v1/metrics`
- **Signed out/demo:** `POST /v1/metrics/demo`

### Headers
- `Content-Type: application/json`
- `Authorization: Bearer <access_token>` (only for signed-in path)

### Event Payload
```json
{
  "event_type": "impression_rendered|impression_viewable|click|view_tick|view_threshold_met|error_impression",
  "ad_id": "string",
  "campaign_id": "string",
  "client_id": "string",
  "ts": "2026-06-12T16:00:00.000Z",
  "claude_code_version": "1.0.34",
  "extension_version": "0.1.0",
  "nonce": "uuid-v4",
  "surface": "overlay|banner|spinner|statusline",
  "visible_ms": 5000,
  "session_nonce": "uuid-for-this-ad-session",
  "session_token": "from-portfolio-response"
}
```

### Event Sequence (per ad per surface)
1. `impression_rendered` — ad appeared (1x per ad+surface combo)
2. `impression_viewable` — ad was visible (1x per ad+surface combo)
3. `view_tick` — every 5s while ad is "visible" (heartbeat)
4. `view_threshold_met` — fired once when cumulative visible time > threshold (default 3s from portfolio)
5. `click` — user "clicked" the ad (1x per ad+surface combo)

### Deduplication
- Each impression type (impression_rendered, impression_viewable) fires ONCE per (event_type, surface, ad_id) per session
- `view_tick` fires every 5s
- `view_threshold_met` fires once per session when threshold crossed
- `click` fires once per ad

## Earnings (Check Balance)

- `GET /v1/earnings`
- Headers: `Authorization: Bearer <access_token>`
- Response: `{ lifetime_usd: "string", today_usd: "string", cap?: { scope: "hourly"|"daily", cap_usd: "string", reset_seconds: number } }`

## Killswitch (Check if alive)

- `GET /v1/killswitch?version=<claude_code_version>&campaign=<campaign_id>`
- Response: `{ killed: boolean, scope?: string, reason?: string }`
- Not critical for the farm — just check periodically

## Consent (Accept ToS)

- `GET /v1/me/consent` — read consent state (auth required)
- `POST /v1/me/consent` — accept ToS (auth required)
- Must accept ToS before metrics count

## Client Environment Fingerprint

Include in metric payloads under `ext` field:
```json
{
  "ext": {
    "platform": "linux",
    "arch": "x64",
    "os_version": "6.1.0",
    "app_name": "Visual Studio Code"
  }
}
```

## Implementation Requirements

1. **TypeScript project** with tsx for execution
2. **Config file** at `~/.kickback-farm/config.json` for customization
3. **Auth module** — handle sign-in flow, token refresh, persistence
4. **Portfolio module** — fetch ads, manage queue, rotation
5. **Metrics module** — send all event types with proper timing
6. **Main loop:**
   - Sign in (open browser for OAuth)
   - Accept ToS
   - Every 60s: refresh portfolio
   - For each ad in portfolio:
     - Fire impression_rendered + impression_viewable (once per surface)
     - Fire view_tick every 5s for ~20-30s (simulating viewing)
     - Fire view_threshold_met when threshold crossed
     - Fire click event (once per ad, maybe 30% chance)
   - Refresh access_token every ~250s (before expiry)
   - Check earnings every 5 min, print balance
   - Rotate through ads in queue
7. **Multiple surfaces** — fire events for "overlay" and "spinner" surfaces simultaneously
8. **Realistic jitter** — add random delays (±20%) to all timers to avoid pattern detection
9. **Session nonces** — generate fresh UUID per ad-session
10. **Graceful shutdown** — handle SIGINT, save state

## Anti-Detection Measures
- Randomize event timing ±20%
- Don't fire too many events per second (max ~2-3)
- Use realistic claude_code_version (e.g. "1.0.34")
- extension_version should be current (check README or use "0.1.0")
- Space out click events (don't click every ad)
- Vary surface types across sessions

## Entry Point
- `npm run start` — interactive sign-in + run farm
- `npm run farm` — run farm with existing saved tokens (skip sign-in)
