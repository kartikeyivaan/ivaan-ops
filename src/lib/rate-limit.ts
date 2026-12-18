import { NextResponse } from "next/server";
import { headers } from "next/headers";

interface RateLimitEntry {
  count: number;
  resetAt: number;
}

const store = new Map<string, RateLimitEntry>();

const CLEANUP_INTERVAL_MS = 60_000;
let lastCleanup = Date.now();

function cleanup() {
  const now = Date.now();
  if (now - lastCleanup < CLEANUP_INTERVAL_MS) return;
  lastCleanup = now;
  for (const [key, entry] of store) {
    if (now > entry.resetAt) store.delete(key);
  }
}

interface RateLimitConfig {
  maxRequests: number;
  windowMs: number;
  keyPrefix: string;
}

export const RATE_LIMIT_TIERS = {
  strict: { maxRequests: 5, windowMs: 60_000, keyPrefix: "strict" } as RateLimitConfig,
  standard: { maxRequests: 20, windowMs: 60_000, keyPrefix: "standard" } as RateLimitConfig,
  relaxed: { maxRequests: 60, windowMs: 60_000, keyPrefix: "relaxed" } as RateLimitConfig,
};

function getClientIp(headersList: Headers): string {
  return (
    headersList.get("x-forwarded-for")?.split(",")[0]?.trim() ||
    headersList.get("x-real-ip") ||
    "unknown"
  );
}

export type RateLimitResult =
  | { limited: false }
  | { limited: true; response: NextResponse };

export async function checkRateLimit(
  config: RateLimitConfig,
  identifier?: string,
): Promise<RateLimitResult> {
  cleanup();

  const headersList = await headers();
  const ip = getClientIp(headersList);
  const key = `${config.keyPrefix}:${identifier || ip}`;

  const now = Date.now();
  const entry = store.get(key);

  if (!entry || now > entry.resetAt) {
    store.set(key, { count: 1, resetAt: now + config.windowMs });
    return { limited: false };
  }

  entry.count++;

  if (entry.count > config.maxRequests) {
    const retryAfterSec = Math.ceil((entry.resetAt - now) / 1000);
    return {
      limited: true,
      response: NextResponse.json(
        {
          code: "RATE_LIMITED",
          message: "Too many requests. Try again later.",
        },
        {
          status: 429,
          headers: { "Retry-After": String(retryAfterSec) },
        },
      ),
    };
  }

  return { limited: false };
}
