import { NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import {
  deletionErrorResponse,
  mapDeletionError,
  optionalActiveCompany,
} from "@/lib/customer-deletion-api";
import { approveCustomerDeletion } from "@/lib/customer-deletion-service";
import { canApproveCustomerDeletion } from "@/lib/customer-permissions";
import { prisma } from "@/lib/prisma";
import { checkRateLimit, RATE_LIMIT_TIERS } from "@/lib/rate-limit";

type RouteContext = { params: Promise<{ id: string }> };

export async function POST(_request: Request, context: RouteContext) {
  const session = await auth();
  if (!session?.user || !canApproveCustomerDeletion(session.user.roles)) {
    return deletionErrorResponse(
      "FORBIDDEN",
      "Only Super Admins can approve customer deletion.",
      403,
    );
  }

  const rl = await checkRateLimit(RATE_LIMIT_TIERS.standard, session.user.id);
  if (rl.limited) return rl.response;

  const { id } = await context.params;
  try {
    return NextResponse.json(
      await approveCustomerDeletion(prisma, {
        requestId: id,
        decidedById: session.user.id,
        companyId: optionalActiveCompany(session),
      }),
    );
  } catch (error) {
    return mapDeletionError(error);
  }
}
