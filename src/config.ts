import { homedir } from "node:os";
import { join } from "node:path";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";

export const API_BASE = "https://kickbacks-backend-gmdaqm2c7q-uw.a.run.app";
export const CONFIG_DIR = join(homedir(), ".kickback-farm");
export const AUTH_PROFILE = process.env.AUTH_PROFILE || "default";
export const AUTH_FILE = join(CONFIG_DIR, `auth-${AUTH_PROFILE}.json`);
export const LOG_PREFIX = AUTH_PROFILE !== "default" ? `[${AUTH_PROFILE}]` : "";
export const CLAUDE_VERSION = "1.0.34";
export const EXT_VERSION = "0.1.0";

export interface StoredAuth {
  access_token?: string;
  refresh_token?: string;
  client_id?: string;
}

export function ensureDir(): void {
  if (!existsSync(CONFIG_DIR)) mkdirSync(CONFIG_DIR, { recursive: true });
}

export function readAuth(): StoredAuth {
  try {
    return JSON.parse(readFileSync(AUTH_FILE, "utf8"));
  } catch {
    return {};
  }
}

export function writeAuth(data: StoredAuth): void {
  ensureDir();
  const existing = readAuth();
  const merged = { ...existing, ...data };
  writeFileSync(AUTH_FILE, JSON.stringify(merged, null, 2), { mode: 0o600 });
}

export function jitter(ms: number, range = 0.2): number {
  return Math.floor(ms * (1 + (Math.random() - 0.5) * 2 * range));
}

export function sleep(ms: number): Promise<void> {
  return new Promise(r => setTimeout(r, ms));
}

export function log(tag: string, msg: string, data?: Record<string, unknown>): void {
  const ts = new Date().toISOString().slice(11, 19);
  const extra = data ? " " + JSON.stringify(data) : "";
  console.log(`[${ts}] ${LOG_PREFIX}[${tag}] ${msg}${extra}`);
}

// ─── Active Hours (Jakarta time, UTC+7) ───
// Shift 1: 09:00 - 17:00 (kantor / kerja)
// Shift 2: 22:00 - 02:00 (malam / lembur)
// Di luar jam ini farm sleep sampai window berikutnya.
const ACTIVE_WINDOWS = [
  { start: 9, end: 17 },   // pagi-sore
  { start: 22, end: 26 },  // malam (26 = 02:00 next day, handled below)
];

export function isActiveHour(): boolean {
  const now = new Date();
  // Convert to Jakarta (UTC+7)
  const jakartaH = (now.getUTCHours() + 7) % 24;
  const jakartaM = now.getUTCMinutes();
  const currentMinutes = jakartaH * 60 + jakartaM;

  for (const w of ACTIVE_WINDOWS) {
    const startMin = w.start * 60;
    const endMin = (w.end % 24) * 60;

    if (w.end > 24) {
      // Window crosses midnight (e.g. 22:00 - 02:00)
      // Active if time >= 22:00 OR time < 02:00
      if (currentMinutes >= startMin || currentMinutes < endMin) return true;
    } else {
      // Normal window (e.g. 09:00 - 17:00)
      if (currentMinutes >= startMin && currentMinutes < endMin) return true;
    }
  }
  return false;
}

export function msUntilNextActiveWindow(): number {
  const now = new Date();
  const jakartaH = (now.getUTCHours() + 7) % 24;
  const jakartaM = now.getUTCMinutes();
  const currentMinutes = jakartaH * 60 + jakartaM;

  // Find the nearest upcoming window start
  const windowStarts = [9 * 60, 22 * 60]; // 09:00, 22:00 in minutes

  let bestDelta = 24 * 60; // default: 24h (shouldn't happen)
  for (const ws of windowStarts) {
    let delta = ws - currentMinutes;
    if (delta <= 0) delta += 24 * 60; // next day
    if (delta < bestDelta) bestDelta = delta;
  }

  // Add ±15min random jitter so it's not exactly on the hour
  const jitterMin = Math.floor((Math.random() - 0.5) * 30);
  bestDelta += jitterMin;
  if (bestDelta < 0) bestDelta += 24 * 60;

  return bestDelta * 60 * 1000; // convert to ms
}
