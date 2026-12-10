/**
 * Attendance geo / network checks (PRD sections 6.2 and 7.1).
 * Pure functions: the server decides pass or fail, never the client.
 */

const EARTH_RADIUS_M = 6_371_000;

export function haversineDistanceM(
  lat1: number,
  lng1: number,
  lat2: number,
  lng2: number,
): number {
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(a)));
}

export function isValidCoordinate(lat: unknown, lng: unknown): boolean {
  return (
    typeof lat === "number" &&
    typeof lng === "number" &&
    Number.isFinite(lat) &&
    Number.isFinite(lng) &&
    lat >= -90 &&
    lat <= 90 &&
    lng >= -180 &&
    lng <= 180
  );
}

export type GpsCheckResult =
  | { ok: true; distanceM: number }
  | { ok: false; reason: "Outside office area" | "GPS accuracy too low" | "Location unavailable"; distanceM: number | null };

export function checkGps(params: {
  lat: number | null | undefined;
  lng: number | null | undefined;
  accuracyM: number | null | undefined;
  office: { latitude: number; longitude: number; radiusM: number; maxAccuracyM: number };
}): GpsCheckResult {
  const { lat, lng, accuracyM, office } = params;
  if (!isValidCoordinate(lat, lng)) {
    return { ok: false, reason: "Location unavailable", distanceM: null };
  }
  const distanceM = haversineDistanceM(lat as number, lng as number, office.latitude, office.longitude);
  if (
    typeof accuracyM !== "number" ||
    !Number.isFinite(accuracyM) ||
    accuracyM < 0 ||
    accuracyM > office.maxAccuracyM
  ) {
    return { ok: false, reason: "GPS accuracy too low", distanceM };
  }
  if (distanceM > office.radiusM) {
    return { ok: false, reason: "Outside office area", distanceM };
  }
  return { ok: true, distanceM };
}

// ---------------------------------------------------------------------------
// IP matching
// ---------------------------------------------------------------------------

function parseIpv4(ip: string): number | null {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(ip);
  if (!m) return null;
  let n = 0;
  for (let i = 1; i <= 4; i++) {
    const octet = Number(m[i]);
    if (octet > 255) return null;
    n = n * 256 + octet;
  }
  return n;
}

/** Normalise an IPv6 address to 8 lowercase hex groups, or null when invalid. */
function normalizeIpv6(ip: string): string | null {
  let addr = ip.toLowerCase();
  if (addr.includes("%")) addr = addr.split("%")[0];
  // Trailing embedded IPv4 (::ffff:1.2.3.4)
  const lastColon = addr.lastIndexOf(":");
  const tail = addr.slice(lastColon + 1);
  if (tail.includes(".")) {
    const v4 = parseIpv4(tail);
    if (v4 === null) return null;
    addr =
      addr.slice(0, lastColon + 1) +
      ((v4 >>> 16) & 0xffff).toString(16) +
      ":" +
      (v4 & 0xffff).toString(16);
  }
  const halves = addr.split("::");
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(":") : [];
  const rest = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  let groups: string[];
  if (halves.length === 2) {
    const missing = 8 - head.length - rest.length;
    if (missing < 1) return null;
    groups = [...head, ...Array(missing).fill("0"), ...rest];
  } else {
    groups = head;
  }
  if (groups.length !== 8) return null;
  const out: string[] = [];
  for (const g of groups) {
    if (!/^[0-9a-f]{1,4}$/.test(g)) return null;
    out.push(g.padStart(4, "0"));
  }
  return out.join(":");
}

/** Canonical form: IPv4 dotted, IPv6 as 8 groups; IPv4-mapped IPv6 becomes IPv4. */
export function normalizeIp(raw: string): string | null {
  const ip = raw.trim();
  if (!ip) return null;
  if (parseIpv4(ip) !== null) return ip;
  const v6 = normalizeIpv6(ip);
  if (!v6) return null;
  if (v6.startsWith("0000:0000:0000:0000:0000:ffff:")) {
    const [hi, lo] = v6.split(":").slice(6).map((g) => parseInt(g, 16));
    return `${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`;
  }
  return v6;
}

/** True for a valid IPv4, IPv4/CIDR or IPv6 (exact) entry of the allow list. */
export function isValidIpOrCidr(entry: string): boolean {
  const value = entry.trim();
  if (value.includes("/")) {
    const [base, bitsRaw] = value.split("/");
    if (!/^\d{1,2}$/.test(bitsRaw ?? "")) return false;
    return parseIpv4(base) !== null && Number(bitsRaw) <= 32;
  }
  return normalizeIp(value) !== null;
}

/**
 * Match a client IP against the allow list. IPv4 supports exact and CIDR;
 * IPv6 is exact match only (v1).
 */
export function matchesAllowedIp(clientIp: string | null | undefined, allowed: string[]): boolean {
  if (!clientIp) return false;
  const ip = normalizeIp(clientIp);
  if (!ip) return false;
  const ipV4 = parseIpv4(ip);
  for (const rawEntry of allowed) {
    const entry = rawEntry.trim();
    if (!entry) continue;
    if (entry.includes("/")) {
      if (ipV4 === null) continue;
      const [base, bitsRaw] = entry.split("/");
      const baseN = parseIpv4(base);
      const bits = Number(bitsRaw);
      if (baseN === null || !Number.isInteger(bits) || bits < 0 || bits > 32) continue;
      const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
      if (((ipV4 & mask) >>> 0) === ((baseN & mask) >>> 0)) return true;
    } else {
      const norm = normalizeIp(entry);
      if (norm && norm === ip) return true;
    }
  }
  return false;
}

// ---------------------------------------------------------------------------
// Trusted client IP extraction
// ---------------------------------------------------------------------------

export interface HeaderReader {
  get(name: string): string | null;
}

function cleanIpToken(token: string): string | null {
  let t = token.trim();
  if (!t) return null;
  if (t.startsWith("[")) {
    const end = t.indexOf("]");
    if (end === -1) return null;
    t = t.slice(1, end);
  } else if (/^\d{1,3}(\.\d{1,3}){3}:\d+$/.test(t)) {
    t = t.slice(0, t.lastIndexOf(":"));
  }
  return normalizeIp(t);
}

/**
 * Read the client IP from the platform-trusted header only (PRD 17).
 *
 * Choice: a client can send any x-forwarded-for / x-real-ip value, but a
 * trusted reverse proxy APPENDS the address it saw to the right of
 * x-forwarded-for. So we never read the left-most (client-controlled) entry:
 * we take the entry `hops` positions from the right, where hops is the number
 * of trusted proxies in front of the app (ATTENDANCE_TRUSTED_PROXY_HOPS,
 * default 1). Other headers (x-real-ip, cf-connecting-ip, ...) are used only
 * when named explicitly in ATTENDANCE_TRUSTED_IP_HEADER, which must be a header
 * the platform overwrites (for example x-vercel-forwarded-for, x-real-ip set
 * by nginx). If the header is missing or has fewer entries than hops, the IP
 * is unknown and the IP check fails closed.
 */
export function extractClientIp(
  headers: HeaderReader,
  env: Record<string, string | undefined> = process.env,
): string | null {
  const headerName = (env.ATTENDANCE_TRUSTED_IP_HEADER || "x-forwarded-for").toLowerCase();
  const value = headers.get(headerName);
  if (!value) return null;
  if (headerName === "x-forwarded-for" || headerName === "forwarded-for") {
    const hopsRaw = Number(env.ATTENDANCE_TRUSTED_PROXY_HOPS ?? "1");
    const hops = Number.isInteger(hopsRaw) && hopsRaw >= 1 ? hopsRaw : 1;
    const parts = value.split(",");
    const idx = parts.length - hops;
    if (idx < 0) return null;
    return cleanIpToken(parts[idx]);
  }
  return cleanIpToken(value.split(",")[0]);
}
