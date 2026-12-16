import { NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import {
  deletionErrorResponse,
  mapDeletionError,
  optionalActiveCompany,
} from "@/lib/customer-deletion-api";
import { withdrawCustomerDeletion } from "@/lib/customer-deletion-service";
import { canRequestCustomerDeletion } from "@/lib/customer-permissions";
import { prisma } from "@/lib/prisma";
import { isSuperAdmin } from "@/lib/rbac";

type RouteContext = { params: Promise<{ id: string }> };

export async function POST(_request: Request, context: RouteContext) {
  const session = await auth();
  if (!session?.user || !canRequestCustomerDeletion(session.user.roles)) {
    return deletionErrorResponse("FORBIDDEN", "You do not have permission for this action.", 403);
  }

  const { id } = await context.params;
  try {
    return NextResponse.json(
      await withdrawCustomerDeletion(prisma, {
        requestId: id,
        userId: session.user.id,
        isSuperAdmin: isSuperAdmin(session.user.roles),
        companyId: optionalActiveCompany(session),
      }),
    );
  } catch (error) {
    return mapDeletionError(error);
  }
}
