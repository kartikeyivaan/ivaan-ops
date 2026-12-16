import { NextResponse } from "next/server";
import { z } from "zod";
import { auth } from "@/lib/auth";
import {
  deletionErrorResponse,
  mapDeletionError,
  optionalActiveCompany,
} from "@/lib/customer-deletion-api";
import { requestCustomerDeletion } from "@/lib/customer-deletion-service";
import { canRequestCustomerDeletion } from "@/lib/customer-permissions";
import { prisma } from "@/lib/prisma";

type RouteContext = { params: Promise<{ id: string }> };

const schema = z.object({ reason: z.string().trim().min(1).max(1000) });

export async function POST(request: Request, context: RouteContext) {
  const session = await auth();
  if (!session?.user || !canRequestCustomerDeletion(session.user.roles)) {
    return deletionErrorResponse("FORBIDDEN", "You do not have permission for this action.", 403);
  }

  const parsed = schema.safeParse(await request.json().catch(() => ({})));
  if (!parsed.success) {
    return deletionErrorResponse("VALIDATION_ERROR", "A reason is required (max 1000 characters).", 400);
  }

  const { id } = await context.params;
  try {
    const created = await requestCustomerDeletion(prisma, {
      customerId: id,
      reason: parsed.data.reason,
      requestedById: session.user.id,
      companyId: optionalActiveCompany(session),
    });
    return NextResponse.json(created, { status: 201 });
  } catch (error) {
    return mapDeletionError(error);
  }
}
