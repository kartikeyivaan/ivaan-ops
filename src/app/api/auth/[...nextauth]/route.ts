import { type NextRequest } from "next/server";
import { handlers } from "@/lib/auth";
import { checkRateLimit, RATE_LIMIT_TIERS } from "@/lib/rate-limit";

export const { GET } = handlers;

export async function POST(request: NextRequest) {
  const result = await checkRateLimit(RATE_LIMIT_TIERS.strict);
  if (result.limited) return result.response;

  return handlers.POST(request);
}
