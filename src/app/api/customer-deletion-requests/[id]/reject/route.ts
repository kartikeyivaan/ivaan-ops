import { NextResponse } from "next/server";
import { z } from "zod";
import { auth } from "@/lib/auth";
import {
  deletionErrorResponse,
  mapDeletionError,
  optionalActiveCompany,
} from "@/lib/customer-deletion-api";
import { rejectCustomerDeletion } from "@/lib/customer-deletion-service";
import { canApproveCustomerDeletion } from "@/lib/customer-permissions";
import { prisma } from "@/lib/prisma";

type RouteContext = { params: Promise<{ id: string }> };

const schema = z.object({ reason: z.string().trim().min(1).max(1000) });

export async function POST(request: Request, context: RouteContext) {
  const session = await auth();
  if (!session?.user || !canApproveCustomerDeletion(session.user.roles)) {
    return deletionErrorResponse(
      "FORBIDDEN",
      "Only Super Admins can reject customer deletion.",
      403,
    );
  }

  const parsed = schema.safeParse(await request.json().catch(() => ({})));
  if (!parsed.success) {
    return deletionErrorResponse("VALIDATION_ERROR", "A rejection reason is required.", 400);
  }

  const { id } = await context.params;
  try {
    return NextResponse.json(
      await rejectCustomerDeletion(prisma, {
        requestId: id,
        decidedById: session.user.id,
        reason: parsed.data.reason,
        companyId: optionalActiveCompany(session),
      }),
    );
  } catch (error) {
    return mapDeletionError(error);
  }
}
