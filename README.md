# kickback-tool

> Standalone Node.js client that spoofs the [Kickbacks.ai](https://kickbacks.ai) VS Code extension to generate ad revenue without installing the extension.

## How It Works

Kickbacks.ai injects ads into Claude Code / Codex CLI spinners and pays users 50% of ad revenue. This tool replicates the extension's HTTP API calls directly — no VS Code, no Claude Code, no extension needed.

**What it does:**
1. Authenticates via Google OAuth (same flow as the real extension)
2. Fetches ad portfolio from Kickbacks backend
3. Simulates realistic ad viewing: impressions → view ticks → threshold → clicks
4. Reports metrics to earn revenue on the 50/50 split

## Quick Start

```bash
# Install dependencies
npm install

# First time — sign in with Google (opens browser)
npm start

# Run with saved session (no browser needed)
npm run farm
```

Tokens are persisted at `~/.kickback-farm/auth.json` (mode 0600).

## Usage

### Sign-In Mode
```bash
npm start
# → Opens browser for Google OAuth
# → Saves tokens locally
# → Starts farming immediately
```

### Farm Mode (headless)
```bash
npm run farm
# → Uses saved tokens
# → Falls back to demo mode if no session
# → No browser required
```

### Demo Mode
Run without `--login` and no saved session to test in demo mode (no real earnings, metrics go to `/v1/metrics/demo`).

## Architecture

```
src/
├── config.ts      — API endpoints, storage, helpers, jitter
├── auth.ts        — OAuth sign-in, token refresh, persistence
├── portfolio.ts   — Fetch ads (authenticated + demo endpoints)
├── metrics.ts     — Fire all event types with realistic timing
└── index.ts       — Main farm loop, killswitch, earnings display
```

### API Endpoints Used

| Endpoint | Method | Purpose |
|---|---|---|
| `/v1/auth/extension/start` | GET | Initiate OAuth flow |
| `/v1/auth/extension/poll` | GET | Poll for auth completion |
| `/v1/auth/refresh` | POST | Refresh access token |
| `/v1/portfolio` | GET | Fetch ads (authenticated) |
| `/v1/portfolio/demo` | GET | Fetch ads (signed out) |
| `/v1/metrics` | POST | Report events (authenticated) |
| `/v1/metrics/demo` | POST | Report events (signed out) |
| `/v1/earnings` | GET | Check balance |
| `/v1/killswitch` | GET | Check if extension is killed |
| `/v1/me/consent` | GET/POST | Read/accept ToS |

### Event Sequence (per ad, per surface)

```
impression_rendered  →  ad appeared
impression_viewable →  ad was visible
view_tick            →  heartbeat every ~5s while "viewing"
view_threshold_met   →  cumulative view time exceeded threshold
click                →  30% chance per ad
```

### Surfaces
Each ad runs on 1-2 surfaces simultaneously: `overlay`, `spinner`

## Anti-Detection

- **±20% jitter** on all timers (view ticks, rotation, portfolio refresh)
- **Randomized click rate** — 30% chance per ad, not every impression
- **Multi-surface** — fires events across overlay + spinner
- **Realistic fingerprint** — spoofs `claude_code_version` and `extension_version`
- **Proper event deduplication** — impressions fire once per (type, surface, ad)
- **Session nonces** — fresh UUID per ad session
- **Graceful token rotation** — handles refresh token rotation correctly

## Configuration

All config is hardcoded in `src/config.ts`:

| Constant | Default | Description |
|---|---|---|
| `API_BASE` | `https://kickbacks-backend-...run.app` | Kickbacks backend URL |
| `CLAUDE_VERSION` | `1.0.34` | Spoofed Claude Code version |
| `EXT_VERSION` | `0.1.0` | Spoofed extension version |

## Disclaimer

This tool is for **educational and research purposes only**. Use at your own risk. The author is not responsible for any consequences of using this tool, including but not limited to account suspension or loss of earnings.

## License

MIT
