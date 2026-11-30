import { NextResponse } from "next/server";
import { z } from "zod";
import { auth } from "@/lib/auth";
import { mapProjectsCompanySessionError, requireProjectsCompany } from "@/lib/company-scope";
import { assertInventoryOpsAllowed } from "@/lib/inventory-audit-service";
import { mapProjectDispatchError, projectDispatchErrorResponse } from "@/lib/project-dispatch-api";
import { canDecideSimpleProjectDispatchCancel } from "@/lib/project-permissions";
import { decideSimpleProjectDispatchCancel } from "@/lib/simple-project-dispatch-service";
import { prisma } from "@/lib/prisma";

export const maxDuration = 60;

type RouteContext = { params: Promise<{ id: string }> };

const bodySchema = z.object({
  approve: z.boolean(),
  remarks: z.string().trim().max(500).optional(),
});

/** Super Admin approves (serials return to origin) or rejects a cancel request. */
export async function POST(request: Request, context: RouteContext) {
  const session = await auth();
  if (!session?.user || !canDecideSimpleProjectDispatchCancel(session.user.roles)) {
    return projectDispatchErrorResponse(
      "FORBIDDEN",
      "Only Super Admin can approve or reject a cancel request.",
      403,
    );
  }

  let companyId: string;
  try {
    companyId = requireProjectsCompany(session);
  } catch (error) {
    const mapped = mapProjectsCompanySessionError(error);
    if (mapped) return projectDispatchErrorResponse(mapped.code, mapped.message, mapped.status);
    throw error;
  }

  const parsed = bodySchema.safeParse(await request.json().catch(() => ({})));
  if (!parsed.success) {
    return projectDispatchErrorResponse("INVALID_INPUT", "Send approve (true or false) and optional remarks.", 400);
  }

  const { id } = await context.params;

  try {
    if (parsed.data.approve) await assertInventoryOpsAllowed(prisma, companyId);
    const dispatch = await decideSimpleProjectDispatchCancel(prisma, {
      companyId,
      dispatchId: id,
      performedById: session.user.id,
      approve: parsed.data.approve,
      remarks: parsed.data.remarks,
    });
    return NextResponse.json(dispatch);
  } catch (error) {
    const mapped = mapProjectDispatchError(error);
    if (mapped) return mapped;
    throw error;
  }
}
