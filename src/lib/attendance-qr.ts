import { createHmac, timingSafeEqual } from "crypto";

/**
 * Rotating QR token (PRD 7.2).
 *
 * token = `${window}.${base64url(HMAC-SHA256(secret, `${locationId}:${secretVersion}:${window}`))}`
 * window = floor(unixSeconds / 30). Current and previous windows are accepted.
 * The signing key is derived from AUTH_SECRET, so nothing extra has to be set up
 * (ATTENDANCE_QR_SECRET, if set, is used instead). Bumping
 * AttendanceLocation.qrSecretVersion rotates every outstanding token.
 *
 * Replay guard (once per user per window): table-free. A successful QR punch
 * stores qrVerified = true with its server time, and the 60 second minimum gap
 * between punches (attendance-punch-service) means a second punch by the same
 * user cannot land earlier than window+2, where this token is no longer
 * accepted. The service additionally rejects any QR-verified punch by the same
 * employee in the last 2 windows (`QR_REPLAY_LOOKBACK_MS`).
 */

export const QR_WINDOW_SECONDS = 30;
export const QR_REPLAY_LOOKBACK_MS = QR_WINDOW_SECONDS * 2 * 1000;

export function getQrSecret(env: Record<string, string | undefined> = process.env): string | null {
  const own = env.ATTENDANCE_QR_SECRET;
  if (own && own.length >= 16) return own;
  // A separate key per purpose: a QR code reveals nothing usable against logins.
  const auth = env.AUTH_SECRET;
  return auth ? createHmac("sha256", auth).update("attendance-qr").digest("base64url") : null;
}

export function qrWindowFor(now: Date | number): number {
  const ms = typeof now === "number" ? now : now.getTime();
  return Math.floor(ms / 1000 / QR_WINDOW_SECONDS);
}

function sign(secret: string, locationId: string, secretVersion: number, window: number): Buffer {
  return createHmac("sha256", secret).update(`${locationId}:${secretVersion}:${window}`).digest();
}

export function createQrToken(params: {
  locationId: string;
  secretVersion?: number;
  now?: Date | number;
  secret?: string | null;
}): { token: string; window: number; expiresAt: Date; secondsRemaining: number } {
  const secret = params.secret ?? getQrSecret();
  if (!secret) throw new Error("AUTH_SECRET is not configured.");
  const nowMs = params.now === undefined ? Date.now() : typeof params.now === "number" ? params.now : params.now.getTime();
  const window = qrWindowFor(nowMs);
  const mac = sign(secret, params.locationId, params.secretVersion ?? 1, window).toString("base64url");
  const expiresMs = (window + 1) * QR_WINDOW_SECONDS * 1000;
  return {
    token: `${window}.${mac}`,
    window,
    expiresAt: new Date(expiresMs),
    secondsRemaining: Math.max(0, Math.ceil((expiresMs - nowMs) / 1000)),
  };
}

export type QrVerifyResult =
  | { ok: true; window: number }
  | { ok: false; reason: "QR expired / invalid" };

export function verifyQrToken(params: {
  token: string | null | undefined;
  locationId: string;
  secretVersion?: number;
  now?: Date | number;
  secret?: string | null;
}): QrVerifyResult {
  const fail: QrVerifyResult = { ok: false, reason: "QR expired / invalid" };
  const secret = params.secret ?? getQrSecret();
  if (!secret || typeof params.token !== "string") return fail;
  const m = /^(\d{1,12})\.([A-Za-z0-9_-]{20,64})$/.exec(params.token.trim());
  if (!m) return fail;
  const claimed = Number(m[1]);
  const current = qrWindowFor(params.now ?? Date.now());
  if (claimed !== current && claimed !== current - 1) return fail;
  const expected = sign(secret, params.locationId, params.secretVersion ?? 1, claimed);
  let given: Buffer;
  try {
    given = Buffer.from(m[2], "base64url");
  } catch {
    return fail;
  }
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return fail;
  return { ok: true, window: claimed };
}
