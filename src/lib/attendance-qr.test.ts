import { describe, expect, it } from "vitest";
import { QR_WINDOW_SECONDS, createQrToken, getQrSecret, qrWindowFor, verifyQrToken } from "./attendance-qr";

const secret = "test-secret-at-least-16-chars";
const loc = "11111111-1111-1111-1111-111111111111";
const t0 = 1_800_000_000_000;

describe("attendance QR", () => {
  it("verifies a fresh token and the previous window, rejects older", () => {
    const { token } = createQrToken({ locationId: loc, now: t0, secret });
    expect(verifyQrToken({ token, locationId: loc, now: t0 + 1000, secret }).ok).toBe(true);
    expect(verifyQrToken({ token, locationId: loc, now: t0 + QR_WINDOW_SECONDS * 1000, secret }).ok).toBe(true);
    expect(verifyQrToken({ token, locationId: loc, now: t0 + 2 * QR_WINDOW_SECONDS * 1000, secret }).ok).toBe(false);
  });
  it("rejects future windows, tampering, other location, other version, other secret", () => {
    const { token } = createQrToken({ locationId: loc, now: t0 + 40_000, secret });
    expect(verifyQrToken({ token, locationId: loc, now: t0, secret }).ok).toBe(false);
    const good = createQrToken({ locationId: loc, now: t0, secret }).token;
    const [w, mac] = good.split(".");
    expect(verifyQrToken({ token: `${w}.${mac.slice(0, -2)}AA`, locationId: loc, now: t0, secret }).ok).toBe(false);
    expect(verifyQrToken({ token: good, locationId: "other", now: t0, secret }).ok).toBe(false);
    expect(verifyQrToken({ token: good, locationId: loc, secretVersion: 2, now: t0, secret }).ok).toBe(false);
    expect(verifyQrToken({ token: good, locationId: loc, now: t0, secret: "another-secret-16-chars" }).ok).toBe(false);
  });
  it("rejects junk and missing", () => {
    for (const token of ["", "abc", null, undefined, "1.2"]) {
      expect(verifyQrToken({ token, locationId: loc, now: t0, secret }).ok).toBe(false);
    }
    expect(verifyQrToken({ token: "x", locationId: loc, now: t0, secret: null }).ok).toBe(false);
  });
  it("derives the key from AUTH_SECRET unless a QR secret is set", () => {
    const derived = getQrSecret({ AUTH_SECRET: "app-auth-secret" });
    expect(derived).toBeTruthy();
    expect(derived).not.toBe("app-auth-secret");
    expect(getQrSecret({ AUTH_SECRET: "app-auth-secret" })).toBe(derived);
    expect(getQrSecret({ AUTH_SECRET: "app-auth-secret", ATTENDANCE_QR_SECRET: secret })).toBe(secret);
    expect(getQrSecret({})).toBeNull();
  });
  it("reports window and remaining seconds", () => {
    const r = createQrToken({ locationId: loc, now: t0, secret });
    expect(r.window).toBe(qrWindowFor(t0));
    expect(r.secondsRemaining).toBeGreaterThan(0);
    expect(r.secondsRemaining).toBeLessThanOrEqual(QR_WINDOW_SECONDS);
  });
});
