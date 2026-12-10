import { describe, expect, it } from "vitest";
import {
  checkGps,
  extractClientIp,
  haversineDistanceM,
  isValidIpOrCidr,
  matchesAllowedIp,
  normalizeIp,
} from "./attendance-geo";

const headers = (h: Record<string, string>) => ({ get: (n: string) => h[n.toLowerCase()] ?? null });
const office = { latitude: 28.6139, longitude: 77.209, radiusM: 100, maxAccuracyM: 100 };

describe("haversine / gps", () => {
  it("is zero for same point and about 111m per 0.001 deg lat", () => {
    expect(haversineDistanceM(10, 10, 10, 10)).toBe(0);
    expect(haversineDistanceM(0, 0, 0.001, 0)).toBeGreaterThan(110);
    expect(haversineDistanceM(0, 0, 0.001, 0)).toBeLessThan(112);
  });
  it("passes inside radius and fails outside", () => {
    expect(checkGps({ lat: 28.6139, lng: 77.209, accuracyM: 10, office }).ok).toBe(true);
    const far = checkGps({ lat: 28.62, lng: 77.209, accuracyM: 10, office });
    expect(far).toMatchObject({ ok: false, reason: "Outside office area" });
  });
  it("rejects poor accuracy and missing location", () => {
    expect(checkGps({ lat: 28.6139, lng: 77.209, accuracyM: 500, office })).toMatchObject({ reason: "GPS accuracy too low" });
    expect(checkGps({ lat: 28.6139, lng: 77.209, accuracyM: null, office }).ok).toBe(false);
    expect(checkGps({ lat: null, lng: null, accuracyM: 5, office })).toMatchObject({ reason: "Location unavailable" });
    expect(checkGps({ lat: 91, lng: 0, accuracyM: 5, office }).ok).toBe(false);
  });
});

describe("IP matching", () => {
  it("matches exact and CIDR IPv4", () => {
    expect(matchesAllowedIp("203.0.113.5", ["203.0.113.5"])).toBe(true);
    expect(matchesAllowedIp("203.0.113.77", ["203.0.113.0/24"])).toBe(true);
    expect(matchesAllowedIp("203.0.114.1", ["203.0.113.0/24"])).toBe(false);
    expect(matchesAllowedIp("1.2.3.4", ["0.0.0.0/0"])).toBe(true);
    expect(matchesAllowedIp(null, ["1.2.3.4"])).toBe(false);
    expect(matchesAllowedIp("1.2.3.4", [])).toBe(false);
  });
  it("matches IPv6 exact, with different notations, and mapped IPv4", () => {
    expect(matchesAllowedIp("2001:db8::1", ["2001:0db8:0:0:0:0:0:1"])).toBe(true);
    expect(matchesAllowedIp("2001:db8::2", ["2001:db8::1"])).toBe(false);
    expect(matchesAllowedIp("::ffff:203.0.113.5", ["203.0.113.5"])).toBe(true);
    expect(matchesAllowedIp("2001:db8::1", ["203.0.113.0/24"])).toBe(false);
  });
  it("validates entries", () => {
    expect(isValidIpOrCidr("10.0.0.0/8")).toBe(true);
    expect(isValidIpOrCidr("10.0.0.0/33")).toBe(false);
    expect(isValidIpOrCidr("999.1.1.1")).toBe(false);
    expect(isValidIpOrCidr("2001:db8::1")).toBe(true);
    expect(isValidIpOrCidr("hello")).toBe(false);
    expect(normalizeIp("nope")).toBeNull();
  });
});

describe("extractClientIp", () => {
  it("ignores client-prepended x-forwarded-for entries (rightmost trusted hop)", () => {
    const h = headers({ "x-forwarded-for": "6.6.6.6, 203.0.113.5" });
    expect(extractClientIp(h, {})).toBe("203.0.113.5");
  });
  it("supports multiple hops and ports", () => {
    const h = headers({ "x-forwarded-for": "6.6.6.6, 203.0.113.5:4040, 10.0.0.1" });
    expect(extractClientIp(h, { ATTENDANCE_TRUSTED_PROXY_HOPS: "2" })).toBe("203.0.113.5");
  });
  it("uses a named platform header and fails closed when missing", () => {
    const h = headers({ "x-real-ip": "203.0.113.9", "x-forwarded-for": "6.6.6.6" });
    expect(extractClientIp(h, { ATTENDANCE_TRUSTED_IP_HEADER: "x-real-ip" })).toBe("203.0.113.9");
    expect(extractClientIp(headers({}), {})).toBeNull();
    expect(extractClientIp(headers({ "x-forwarded-for": "1.1.1.1" }), { ATTENDANCE_TRUSTED_PROXY_HOPS: "2" })).toBeNull();
  });
});
